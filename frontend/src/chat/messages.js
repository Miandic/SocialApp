import { t } from "../shared/i18n.js";
import { devices, messenger } from "../api.js";
import { decryptMessage, encryptForDevices, loadHistorySnapshot, preloadSession } from "../crypto.js";

const LOCKED = "🔒 [encrypted]";
const BUNDLE_TTL = 60_000;

export async function decodeMessage(message) {
  const { sender_device_id: id, encrypted_content: content, nonce } = message;
  if (content === "e2ee" && !nonce) return { ...message, content: LOCKED, missingCopy: true };
  if (!id || !nonce) return { ...message, content };
  try {
    return { ...message, content: await decryptMessage(content, nonce, id, message.sender_identity_key) };
  } catch {
    // Older history entries do not include the sender's public key.
    try {
      const bundles = await devices.getUserBundles(message.sender_id);
      const key = bundles.find((bundle) => bundle.device_id === id)?.identity_key;
      if (key) return { ...message, content: await decryptMessage(content, nonce, id, key) };
    } catch {
      /* An unavailable device shouldn't hide the rest of the history. */
    }
    return { ...message, content: LOCKED };
  }
}

// Live entries take precedence over a delayed GET. Keep deletions made during
// that GET so it cannot resurrect a message removed on another device.
export function mergeMessages(history, live, removed = new Set()) {
  const byId = new Map();
  for (const msg of [...history, ...live]) {
    if (removed.has(msg.id)) continue;
    if (msg.content === LOCKED && byId.has(msg.id)) continue;
    byId.set(msg.id, msg);
  }
  return [...byId.values()].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

export function messageStore(device, send) {
  const cache = new Map();

  async function getBundles(chat) {
    const entry = cache.get(chat.id);
    if (entry && Date.now() - entry.time < BUNDLE_TTL) return entry.bundles;
    const users = [...new Set(chat.members.map((m) => m.user_id))];
    const bundles = (await Promise.all(users.map(devices.getUserBundles))).flat();
    await Promise.all(bundles.map((b) => preloadSession(b.device_id, b.identity_key)));
    cache.set(chat.id, { time: Date.now(), bundles });
    return bundles;
  }

  async function history(chat) {
    if (!device.plain) await getBundles(chat);
    const ids = [...new Set([device.historyId, device.id].filter(Boolean))];
    if (device.plain) ids.push(null);
    const pages = await Promise.all(ids.map((id) => messenger.getMessages(chat.id, id)));
    const snapshot = device.plain ? null : await loadHistorySnapshot();
    const archived = snapshot?.chats?.[chat.id] ?? [];
    const messages = await Promise.all(pages.flatMap((page) => page.reverse().map(decodeMessage)));
    return mergeMessages(archived, messages);
  }

  async function publish(chat, content, type) {
    const msg = { type: "send_message", chat_id: chat.id, message_type: type };
    if (device.plain) {
      msg.encrypted_content = content;
      msg.nonce = type + "-" + Date.now();
    } else {
      const bundles = await getBundles(chat);
      if (!bundles.length)
        throw new Error(t("Cannot send: encryption keys not loaded. Try reopening the chat."));
      msg.device_ciphertexts = await encryptForDevices(content, bundles);
    }
    send(msg);
  }

  function observe(message) {
    const cached = cache.get(message.chat_id);
    if (cached && !cached.bundles.some((b) => b.device_id === message.sender_device_id)) {
      cache.delete(message.chat_id);
    }
  }

  return { history, publish, observe, invalidate: () => cache.clear() };
}

export async function shareHistory(userId, client, recipientId) {
  const bundles = await devices.getUserBundles(userId);
  const recipient = bundles.find((b) => b.device_id === recipientId);
  if (!recipient) throw new Error(t("Recipient device bundle not found"));
  const snapshot = { version: 1, chats: {} };
  for (const chat of await messenger.listChats(client.device.id)) {
    const entries = await client.history(chat);
    snapshot.chats[chat.id] = entries
      .filter((m) => m.content !== LOCKED)
      .map(({ id, sender_id, sender_device_id, sender_username, content, message_type, created_at }) => ({
        id,
        sender_id,
        sender_device_id,
        sender_username,
        content,
        message_type,
        created_at,
      }));
  }
  const [encrypted] = await encryptForDevices(JSON.stringify(snapshot), [recipient]);
  await devices.sendHistoryPackage({
    sender_device_id: client.device.id,
    recipient_device_id: recipientId,
    ciphertext: encrypted.encrypted_content,
    nonce: encrypted.nonce,
  });
}
