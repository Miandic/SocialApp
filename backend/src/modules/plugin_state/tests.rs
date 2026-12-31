use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

// Run with a disposable PostgreSQL server and DATABASE_URL set:
// cargo test plugin_state::tests::transactions -- --ignored
#[sqlx::test]
#[ignore = "requires a disposable PostgreSQL server"]
async fn transactions(pool: sqlx::PgPool) {
    let author:Uuid=sqlx::query_scalar("INSERT INTO users(username,email,password_hash) VALUES('host','host@example.com','unused') RETURNING id")
        .fetch_one(&pool).await.unwrap();
    let post: Uuid = sqlx::query_scalar(
        "INSERT INTO posts(author_id,content,document) VALUES($1,'game','{}') RETURNING id",
    )
    .bind(author)
    .fetch_one(&pool)
    .await
    .unwrap();
    let run = |op| async {
        let mut tx = pool.begin().await?;
        let request = Request { path: vec![], op };
        let result = execute(&mut tx, "post", post, author, request).await?;
        tx.commit().await?;
        Ok::<Value, AppError>(result)
    };
    let save = || Op::SharedSet {
        key: "board".into(),
        value: json!(7),
        version: Some(0),
    };
    let (a, b) = tokio::join!(run(save()), run(save()));
    assert!(matches!(
        (a, b),
        (Ok(_), Err(AppError::Conflict(_))) | (Err(AppError::Conflict(_)), Ok(_))
    ));
    let instance: i64 = sqlx::query_scalar("SELECT id FROM plugin_instances WHERE post_id=$1")
        .bind(post)
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO plugin_events(instance_id,seq,user_id,action_id,payload,bytes)
        SELECT $1,n,$2,gen_random_uuid(),'{}',2 FROM generate_series(1,10000) n",
    )
    .bind(instance)
    .bind(author)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE plugin_instances SET head=10000,event_count=10000,event_bytes=20000,event_wire_bytes=20000 WHERE id=$1")
        .bind(instance).execute(&pool).await.unwrap();
    let action_id = Uuid::new_v4();
    let append = || Op::Append {
        action_id,
        value: json!({"type":"click"}),
    };
    assert!(matches!(run(append()).await, Err(AppError::QuotaExceeded)));
    let page = run(Op::Read { after: 0 }).await.unwrap();
    assert_eq!(page["events"][0]["seq"], 1);
    assert_eq!(page["hasMore"], true);
    run(op(
        json!({"op":"session.configure","rules":{"overflow":"dropOldest"}}),
    ))
    .await
    .unwrap();
    assert_eq!(run(append()).await.unwrap()["seq"], 10001);
    assert_eq!(
        run(Op::Read { after: 0 }).await.unwrap()["droppedThrough"],
        1
    );
    run(Op::Compact {
        through: 10000,
        value: json!(10000),
    })
    .await
    .unwrap();
    let page = run(Op::Read { after: 0 }).await.unwrap();
    assert_eq!(page["snapshot"], json!({"through":10000,"value":10000}));
    assert_eq!(page["events"].as_array().unwrap().len(), 1);
    assert_eq!(page["events"][0]["seq"], 10001);
    run(Op::Compact {
        through: 10001,
        value: json!(10001),
    })
    .await
    .unwrap();
    assert_eq!(run(append()).await.unwrap()["seq"], 10001);
    assert_eq!(
        run(Op::Read { after: 10001 }).await.unwrap()["events"],
        json!([])
    );
}

fn op(fields: Value) -> Op {
    serde_json::from_value(fields).unwrap()
}

#[test]
fn nested_paths_and_wire_field_names() {
    let request = |path: Value, key: &str| {
        serde_json::from_value::<Request>(json!({
            "op":"personal.get","key":key,"path":path,"ifVersion":4
        }))
        .unwrap()
    };
    let req = request(json!([]), "my data");
    req.validate().unwrap();
    assert!(matches!(
        req.op,
        Op::PersonalGet {
            if_version: Some(4),
            ..
        }
    ));
    request(json!(vec!["a".repeat(64); 8]), &"ñ".repeat(64))
        .validate()
        .unwrap();
    for path in [
        json!([""]),
        json!(["a\0b"]),
        json!(vec!["x"; 9]),
        json!(["ñ".repeat(33)]),
    ] {
        assert!(request(path, "key").validate().is_err())
    }
    for key in ["", "\0", &"x".repeat(129)] {
        assert!(request(json!([]), key).validate().is_err())
    }
    let action = Uuid::new_v4();
    assert!(
        matches!(op(json!({"op":"events.append","actionId":action,"value":{"type":"click"}})),Op::Append{action_id,..} if action_id==action)
    );
}

#[test]
fn viewer_join_capacity_permissions_and_transfer() {
    let [author, player, viewer] = [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()];
    let mut s = Session::new(author);
    assert_eq!(
        s.view()["participants"],
        json!([{"userId":author,"write":true,"emit":true}])
    );
    assert!(s.permit(player, false).is_err());
    assert!(s.permit(player, true).is_err());
    let configure = op(json!({"op":"session.configure","rules":{"maxPlayers":2,"emit":true}}));
    assert!(s.apply(player, &configure).is_err());
    s.apply(author, &configure).unwrap();
    s.apply(player, &Op::Join).unwrap();
    s.apply(player, &Op::Join).unwrap();
    assert!(s.apply(viewer, &Op::Join).is_err());
    s.permit(player, true).unwrap();
    assert!(s.permit(player, false).is_err());
    let change = op(
        json!({"op":"session.setPermissions","userId":player,"rights":{"write":true,"emit":false}}),
    );
    s.apply(author, &change).unwrap();
    assert!(s.permit(player, true).is_err());
    s.permit(player, false).unwrap();
    assert!(s
        .apply(author, &Op::TransferHost { user_id: viewer })
        .is_err());
    s.apply(author, &Op::TransferHost { user_id: player })
        .unwrap();
    assert!(s.apply(author, &configure).is_err());
    assert!(s.permit(author, false).is_err());
    s.permit(player, true).unwrap();
    s.apply(player, &Op::Leave).unwrap();
    s.require_host(author).unwrap();
    s.apply(author, &Op::Leave).unwrap();
    assert_eq!(s.view()["ended"], true);
    assert!(s.apply(player, &Op::Join).is_err());
}

#[test]
fn session_roundtrip_enforces_disconnect_policy() {
    let author = Uuid::new_v4();
    let next = Uuid::new_v4();
    let mut session = Session::new(author);
    assert!(!session.expire(i64::MAX));
    session.apply(author,&op(json!({"op":"session.configure","rules":{"onDisconnect":"transfer","overflow":"dropOldest"}}))).unwrap();
    assert_eq!(session.overflow(), Overflow::DropOldest);
    session.apply(next, &Op::Join).unwrap();
    let mut saved: Session = serde_json::from_value(json!(session)).unwrap();
    assert_eq!(saved, session);
    let last = json!(session)["lastSeen"].as_i64().unwrap();
    assert!(!saved.expire(last + 29));
    assert!(saved.expire(last + 30));
    saved.require_host(next).unwrap();
    assert!(saved.apply(author, &Op::Heartbeat).is_err());
    saved
        .apply(
            next,
            &op(json!({"op":"session.configure","rules":{"onDisconnect":"end"}})),
        )
        .unwrap();
    assert!(saved.expire(i64::MAX));
    assert!(saved.permit(next, true).is_err());
}

#[test]
fn encrypted_payload_requires_valid_envelope_and_counts_cleartext_bytes() {
    let device = Uuid::new_v4();
    let nonce = STANDARD.encode([1; 12]);
    let key = json!({"device_id":device,"encrypted_content":STANDARD.encode([2;60]),"nonce":nonce});
    let mut envelope = json!({"sealed":1,"sender":device,"data":STANDARD.encode([3;4112]),"iv":nonce,"keys":[key]});
    assert_eq!(storage::payload(envelope.clone(), true).unwrap().1, 4096);
    assert!(storage::payload(json!("secret"), true).is_err());
    envelope["keys"] = json!([key, key]);
    assert!(storage::payload(envelope.clone(), true).is_err());
    envelope["keys"] = json!([key]);
    envelope["iv"] = json!("bad");
    assert!(storage::payload(envelope, true).is_err());
    let value = json!({"opaque":"\0"});
    let (serialized, n) = storage::payload(value.clone(), false).unwrap();
    assert_eq!(n as usize, serialized.len());
    assert_eq!(storage::parse(&serialized).unwrap(), value);
}
