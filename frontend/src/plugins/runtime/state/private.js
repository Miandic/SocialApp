import { base64ToBuf, bufToBase64 } from "../../../crypto.js";
import { requireState, StateError } from "./limits.js";

const encode = value => new TextEncoder().encode(JSON.stringify(value));
async function digest(value) {
  return bufToBase64(await crypto.subtle.digest("SHA-256", encode(value)));
}

// Each value has a fresh content key. Only the small key is encrypted once
// per verified device using the chat's existing session machinery.
export function privateState({ device, keys, members }, messageId, userId, loadBundles) {
  const users = [...new Set(members.map(member => member.user_id))];
  const recipients = new Map();

  async function bundles(personal) {
    requireState(device?.verified && users.includes(userId), "KEY_UNAVAILABLE");
    const now = Date.now();
    const entries = await Promise.all((personal ? [userId] : users).map(async id => {
      let entry = recipients.get(id);
      if (!entry || now >= entry.expires) {
        entry = { expires: now + 15000, task: loadBundles(id) };
        recipients.set(id, entry);
      }
      try {
        return await entry.task;
      } catch (error) {
        recipients.delete(id);
        throw error;
      }
    }));
    return entries.flat();
  }

  return async function execute(request, send) {
    const { op, path, key } = request;
    const area = op.split(".")[0];
    const personal = area === "personal";
    const wire = { ...request };
    if (key !== undefined) wire.key = await digest([messageId, path, area, key]);
    const audience = personal ? userId : null;
    const aad = (purpose, actor) => encode(["diffract-state-v1", messageId, path, area, key, audience, purpose, actor]);

    async function seal(value, purpose, actor) {
      const targets = await bundles(personal);
      requireState(targets.some(b => b.device_id === device.id), "KEY_UNAVAILABLE");
      const raw = crypto.getRandomValues(new Uint8Array(32));
      const secret = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(purpose, actor) }, secret, encode(value));
      const copies = await keys.encryptForDevices(bufToBase64(raw), targets);
      return { sealed: 1, sender: device.id, data: bufToBase64(data), iv: bufToBase64(iv), keys: copies };
    }

    async function open(envelope, purpose, actor) {
      requireState(envelope?.sealed === 1 && Array.isArray(envelope.keys), "KEY_UNAVAILABLE");
      const targets = await bundles(personal);
      const sender = targets.find(b => b.device_id === envelope.sender);
      const copy = [device.id, device.historyId].filter(Boolean)
        .map(id => envelope.keys.find(b => b.device_id === id)).find(Boolean);
      requireState(sender && copy, "KEY_UNAVAILABLE");
      try {
        const raw = await keys.decryptMessage(copy.encrypted_content, copy.nonce, envelope.sender, sender.identity_key);
        const secret = await crypto.subtle.importKey("raw", base64ToBuf(raw), "AES-GCM", false, ["decrypt"]);
        const options = { name: "AES-GCM", iv: base64ToBuf(envelope.iv), additionalData: aad(purpose, actor) };
        const data = await crypto.subtle.decrypt(options, secret, base64ToBuf(envelope.data));
        return JSON.parse(new TextDecoder().decode(data));
      } catch {
        throw new StateError("KEY_UNAVAILABLE");
      }
    }

    if (op.endsWith(".set")) wire.value = await seal(request.value, "value");
    if (op === "events.append") wire.value = await seal(request.value, "event", userId);
    if (op === "events.compact") wire.value = await seal(request.value, "snapshot", request.through);
    const result = await send(wire);
    if (op.endsWith(".get") && result.value != null) result.value = await open(result.value, "value");
    if (op === "events.read") {
      const { snapshot, events } = result;
      if (snapshot) snapshot.value = await open(snapshot.value, "snapshot", snapshot.through);
      for (const event of events) event.value = await open(event.value, "event", event.userId);
    }
    return result;
  };
}
