use axum::{
    extract::{
        ws::{Message, WebSocket},
        Query, State, WebSocketUpgrade,
    },
    response::IntoResponse,
};
use futures::{SinkExt, StreamExt};
use jsonwebtoken::{decode, DecodingKey, Validation};
use serde::Deserialize;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::middleware::auth::{Claims, TokenType};
use crate::modules::devices::DevicesRepo;
use crate::state::AppState;

use super::hub::ConnectionHub;
use super::models::*;
use super::repo::MessengerRepo;

#[derive(Debug, Deserialize)]
pub struct WsAuthQuery {
    pub token: String,
    pub device_id: Option<Uuid>,
}

/// WebSocket upgrade handler.
///
/// The browser WebSocket API cannot send custom headers, so credentials are
/// passed via query params. The encrypted browser chat also requires a device ID.
pub async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Query(query): Query<WsAuthQuery>,
) -> Result<impl IntoResponse, crate::errors::AppError> {
    let claims = decode::<Claims>(
        &query.token,
        &DecodingKey::from_secret(state.config.jwt_secret.as_bytes()),
        &Validation::default(),
    )
    .map_err(|e| crate::errors::AppError::Unauthorized(format!("Invalid token: {e}")))?
    .claims;

    if claims.token_type != TokenType::Access {
        return Err(crate::errors::AppError::Unauthorized(
            "Expected access token".into(),
        ));
    }

    let user_id = claims.sub;
    let device_id = match query.device_id {
        Some(device_id) if DevicesRepo::device_belongs_to_user(&state.db, device_id, user_id).await? => {
            Some(device_id)
        }
        None if state.config.plain_web_chat => None,
        _ => {
            return Err(crate::errors::AppError::Unauthorized(
                "Device not registered for this account".into(),
            ));
        }
    };
    let username = claims.username;

    Ok(ws.on_upgrade(move |socket| {
        handle_socket(socket, state, user_id, device_id, username)
    }))
}

async fn handle_socket(
    socket: WebSocket,
    state: AppState,
    user_id: Uuid,
    device_id: Option<Uuid>,
    username: String,
) {
    let (mut sender, mut receiver) = socket.split();

    let connection_id = device_id.unwrap_or_else(Uuid::new_v4);
    let mut hub_rx = state.hub.register(user_id, connection_id).await;

    if let Some(device_id) = device_id {
        if let Err(e) = DevicesRepo::touch_last_seen(&state.db, device_id).await {
            tracing::warn!("Failed to touch last_seen for device {device_id}: {e}");
        }
    }

    tracing::info!("WS connected: {username} / connection {connection_id}");

    // A reconnect can replace this device in the hub while a write is in flight.
    // Keep acknowledgements on the originating socket even in that case.
    let (replies, mut reply_rx) = mpsc::unbounded_channel();
    let mut send_task = tokio::spawn(async move {
        loop {
            let Some(msg) = (tokio::select! {
                reply = reply_rx.recv() => reply,
                event = hub_rx.recv() => event,
            }) else { break };
            let text = match serde_json::to_string(&msg) {
                Ok(s) => s,
                Err(e) => {
                    tracing::error!("Failed to serialize WS message: {e}");
                    continue;
                }
            };
            if sender.send(Message::Text(text.into())).await.is_err() {
                break;
            }
        }
    });

    // Receive WebSocket messages → process
    let hub = state.hub.clone();
    let recv_state = state.clone();
    let username_clone = username.clone();
    let mut recv_task = tokio::spawn(async move {
        while let Some(Ok(msg)) = receiver.next().await {
            match msg {
                Message::Text(text) => {
                    if let Ok(client_msg) = serde_json::from_str::<WsClientMessage>(&text) {
                        handle_client_message(
                            &recv_state,
                            &hub,
                            &replies,
                            user_id,
                            device_id,
                            &username_clone,
                            client_msg,
                        )
                        .await;
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
    });

    tokio::select! {
        _ = &mut send_task => recv_task.abort(),
        _ = &mut recv_task => send_task.abort(),
    }

    state.hub.unregister(user_id, connection_id).await;
    tracing::info!("WS disconnected: {username} / connection {connection_id}");
}

async fn chat_member_ids(state: &AppState, chat_id: Uuid) -> Vec<Uuid> {
    match MessengerRepo::get_chat_members(&state.db, chat_id).await {
        Ok(members) => members.iter().map(|m| m.user_id).collect(),
        Err(e) => {
            tracing::error!("Failed to fetch members for chat {chat_id}: {e}");
            vec![]
        }
    }
}

async fn message_result(
    hub: &ConnectionHub,
    replies: &mpsc::UnboundedSender<WsServerMessage>,
    sender_id: Uuid,
    request_id: Option<Uuid>,
    error: Option<&str>,
) {
    if let Some(request_id) = request_id {
        let _ = replies.send(WsServerMessage::MessageResult { request_id, ok: error.is_none() });
    } else if let Some(message) = error {
        hub.send_to_user(sender_id, WsServerMessage::Error { message: message.into() }).await;
    }
}

async fn handle_client_message(
    state: &AppState,
    hub: &ConnectionHub,
    replies: &mpsc::UnboundedSender<WsServerMessage>,
    sender_id: Uuid,
    sender_device_id: Option<Uuid>,
    sender_username: &str,
    msg: WsClientMessage,
) {
    match msg {
        WsClientMessage::SendMessage {
            chat_id,
            request_id,
            media_ids,
            payload,
            message_type,
        } => {
            let reply = |error| message_result(hub, replies, sender_id, request_id, error);
            if !MessengerRepo::is_chat_member(&state.db, chat_id, sender_id)
                .await
                .unwrap_or(false)
            {
                reply(Some("Not a member of this chat")).await;
                return;
            }

            let msg_type = message_type.as_deref().unwrap_or("text");

            let (sender_device_id, device_ciphertexts) = match (payload, sender_device_id) {
                (MessagePayload::Plain { encrypted_content, nonce }, _) if state.config.plain_web_chat => {
                    let stored = match MessengerRepo::store_message(
                        &state.db, chat_id, sender_id, &encrypted_content, &nonce, msg_type, &media_ids,
                    )
                    .await
                    {
                        Ok(message) => message,
                        Err(e) => {
                            tracing::error!("Failed to store message: {e}");
                            reply(Some("Message could not be saved")).await;
                            return;
                        }
                    };
                    reply(None).await;
                    let member_ids = chat_member_ids(state, chat_id).await;
                    hub.send_to_users(
                        &member_ids,
                        WsServerMessage::NewMessage {
                            id: stored.id,
                            chat_id,
                            sender_id,
                            sender_device_id: None,
                            sender_username: sender_username.to_string(),
                            sender_identity_key: None,
                            encrypted_content: stored.encrypted_content,
                            nonce: stored.nonce,
                            message_type: stored.message_type,
                            created_at: stored.created_at,
                        },
                    )
                    .await;
                    return;
                }
                (MessagePayload::PerDevice { device_ciphertexts }, Some(device_id))
                    if !state.config.plain_web_chat =>
                {
                    (device_id, device_ciphertexts)
                }
                _ => {
                    reply(Some("Message format does not match the browser chat mode")).await;
                    return;
                }
            };

            let stored = match MessengerRepo::store_message_e2ee(
                &state.db,
                chat_id,
                sender_id,
                sender_device_id,
                msg_type,
                &device_ciphertexts,
                &media_ids,
            )
            .await
            {
                Ok(m) => m,
                Err(e) => {
                    tracing::error!("Failed to store message: {e}");
                    reply(Some("Message could not be saved")).await;
                    return;
                }
            };

            reply(None).await;
            let member_ids = chat_member_ids(state, chat_id).await;

            // Fetch the sender's identity key once so every recipient can
            // (re-)derive the shared session key without an extra REST call.
            let sender_identity_key =
                match DevicesRepo::get_device_identity_key(&state.db, sender_device_id).await {
                    Ok(k) => k,
                    Err(e) => {
                        tracing::error!(
                            "Failed to fetch identity key for device {sender_device_id}: {e}"
                        );
                        String::new()
                    }
                };

            // Notify every online device.
            // Devices with a matching ciphertext receive the decryptable content.
            // Devices without one still get a notification (placeholder ciphertext)
            // so the UI updates in real time; they'll see 🔒 and can re-fetch via REST.
            for &member_id in &member_ids {
                let online = hub.online_device_ids(member_id).await;
                for online_device_id in online {
                    let dc = device_ciphertexts
                        .iter()
                        .find(|dc| dc.device_id == online_device_id);

                    hub.send_to_device(
                        member_id,
                        online_device_id,
                        WsServerMessage::NewMessage {
                            id: stored.id,
                            chat_id,
                            sender_id,
                            sender_device_id: Some(sender_device_id),
                            sender_username: sender_username.to_string(),
                            sender_identity_key: Some(sender_identity_key.clone()),
                            encrypted_content: dc
                                .map(|d| d.encrypted_content.clone())
                                .unwrap_or_else(|| stored.encrypted_content.clone()),
                            nonce: dc
                                .map(|d| d.nonce.clone())
                                .unwrap_or_else(|| stored.nonce.clone()),
                            message_type: stored.message_type.clone(),
                            created_at: stored.created_at,
                        },
                    )
                    .await;
                }
            }
        }

        WsClientMessage::Typing { chat_id } => {
            let other_ids: Vec<Uuid> = chat_member_ids(state, chat_id)
                .await
                .into_iter()
                .filter(|&id| id != sender_id)
                .collect();

            hub.send_to_users(
                &other_ids,
                WsServerMessage::Typing {
                    chat_id,
                    user_id: sender_id,
                    username: sender_username.to_string(),
                },
            )
            .await;
        }

        WsClientMessage::MarkRead {
            chat_id,
            message_id,
        } => {
            let last_read_at =
                match MessengerRepo::update_last_read(&state.db, chat_id, sender_id, message_id)
                    .await
                {
                    Ok(Some(last_read_at)) => last_read_at,
                    Ok(None) => return,
                    Err(e) => {
                        tracing::warn!("Failed to update last read: {e}");
                        return;
                    }
                };
            let member_ids = chat_member_ids(state, chat_id).await;

            hub.send_to_users(
                &member_ids,
                WsServerMessage::MessagesRead {
                    chat_id,
                    user_id: sender_id,
                    last_read_message_id: message_id,
                    last_read_at,
                },
            )
            .await;
        }

        WsClientMessage::DeleteMessage {
            chat_id,
            message_id,
        } => {
            if !MessengerRepo::is_chat_member(&state.db, chat_id, sender_id)
                .await
                .unwrap_or(false)
            {
                hub.send_to_user(
                    sender_id,
                    WsServerMessage::Error {
                        message: "Not a member of this chat".into(),
                    },
                )
                .await;
                return;
            }

            let deleted =
                MessengerRepo::delete_message(&state.db, chat_id, message_id, sender_id)
                    .await
                    .unwrap_or(false);

            if !deleted {
                hub.send_to_user(
                    sender_id,
                    WsServerMessage::Error {
                        message: "Message not found or permission denied".into(),
                    },
                )
                .await;
                return;
            }

            let member_ids = chat_member_ids(state, chat_id).await;
            hub.send_to_users(
                &member_ids,
                WsServerMessage::MessageDeleted { chat_id, message_id },
            )
            .await;
        }

        WsClientMessage::RequestKeyBundles { user_id } => {
            match DevicesRepo::get_user_device_bundles(&state.db, user_id).await {
                Ok(devices) => {
                    hub.send_to_user(
                        sender_id,
                        WsServerMessage::KeyBundles { user_id, devices },
                    )
                    .await;
                }
                Err(e) => {
                    tracing::error!("Failed to fetch key bundles for {user_id}: {e}");
                    hub.send_to_user(
                        sender_id,
                        WsServerMessage::Error {
                            message: "Failed to fetch key bundles".into(),
                        },
                    )
                    .await;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn acknowledgements_are_socket_local_and_legacy_errors_still_work() {
        let hub = ConnectionHub::new();
        let user = Uuid::new_v4();
        let mut other = hub.register(user, Uuid::new_v4()).await;
        let (replies, mut rx) = mpsc::unbounded_channel();
        let id = Uuid::new_v4();
        for error in [None, Some("failed")] {
            message_result(&hub, &replies, user, Some(id), error).await;
            assert_eq!(serde_json::to_value(rx.try_recv().unwrap()).unwrap(),
                json!({"type":"message_result", "request_id":id, "ok":error.is_none()}));
            assert!(other.try_recv().is_err());
        }
        message_result(&hub, &replies, user, None, None).await;
        assert!(other.try_recv().is_err());
        message_result(&hub, &replies, user, None, Some("failed")).await;
        assert!(matches!(other.try_recv(), Ok(WsServerMessage::Error { .. })));
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn request_id_is_optional_for_both_payloads() {
        for mut body in [json!({"encrypted_content":"text","nonce":"n"}),
                         json!({"device_ciphertexts":[]})] {
            body["type"] = json!("send_message");
            body["chat_id"] = json!(Uuid::new_v4());
            for expected in [None, Some(Uuid::new_v4())] {
                if let Some(id) = expected {
                    body["media_ids"] = json!([Uuid::new_v4()]);
                    body["request_id"] = json!(id);
                }
                let msg: WsClientMessage = serde_json::from_value(body.clone()).unwrap();
                assert!(matches!(msg, WsClientMessage::SendMessage { request_id, .. } if request_id == expected));
            }
        }
    }
}
