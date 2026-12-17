import { devices, messenger } from "../api.js";
import {
  generatePreKeys,
  getDeviceName,
  getIdentityPublicKeyBase64,
  loadDeviceId,
  loadHistoryDeviceId,
  loadOrCreateIdentityKeys,
  storeDeviceId,
} from "../crypto.js";

export async function initializeDevice(signal) {
  const plain = await messenger.getPlainWebChat();
  if (plain) return { plain: true, id: null, verified: false };

  signal.throwIfAborted();
  await loadOrCreateIdentityKeys();
  const id = await loadDeviceId();
  const historyId = await loadHistoryDeviceId();
  signal.throwIfAborted();
  if (id) {
    const known = (await devices.list()).find((item) => item.id === id);
    if (known) return { id, verified: known.is_verified, historyId };
  }

  const identity = await getIdentityPublicKeyBase64();
  const keys = await generatePreKeys();
  signal.throwIfAborted();
  const device = await devices.register({
    device_name: getDeviceName(),
    identity_key: identity,
    signed_pre_key: keys.signedPreKey,
    signed_pre_key_signature: keys.signedPreKeySignature,
    one_time_pre_keys: keys.oneTimePreKeys,
  });
  signal.throwIfAborted();
  await storeDeviceId(device.device_id);
  return { id: device.device_id, verified: device.is_verified, historyId };
}
