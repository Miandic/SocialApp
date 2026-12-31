import { devices, messenger } from "../api.js";
import { getDeviceName } from "../crypto.js";

export async function initializeDevice(userId, keys, signal) {
  const plain = await messenger.getPlainWebChat();
  if (plain) return { plain: true, id: null, verified: false };

  // Tabs sharing a browser must agree on one registration for this account.
  const initialize = () => registerOrResume(keys, signal);
  return navigator.locks
    ? navigator.locks.request(`diffract:device:${userId}`, { signal }, initialize)
    : initialize();
}

async function registerOrResume(keys, signal) {
  signal.throwIfAborted();
  await keys.loadOrCreateIdentityKeys();
  const id = await keys.loadDeviceId();
  const historyId = await keys.loadHistoryDeviceId();
  signal.throwIfAborted();
  if (id) {
    const known = (await devices.list()).find((item) => item.id === id);
    if (known) return { id, verified: known.is_verified, historyId };
  }

  const identity = await keys.getIdentityPublicKeyBase64();
  const preKeys = await keys.generatePreKeys();
  signal.throwIfAborted();
  const device = await devices.register({
    device_name: getDeviceName(),
    identity_key: identity,
    signed_pre_key: preKeys.signedPreKey,
    signed_pre_key_signature: preKeys.signedPreKeySignature,
    one_time_pre_keys: preKeys.oneTimePreKeys,
  });
  signal.throwIfAborted();
  await keys.storeDeviceId(device.device_id);
  return { id: device.device_id, verified: device.is_verified, historyId };
}
