// Each authenticated workspace owns its own identity, sessions and history.
// Pending work keeps its original account even if the user signs out mid-request.
const STORE = "keys";

function openDb(userId) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(`diffract-crypto:${userId}`, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// ─── Encoding helpers ─────────────────────────────────────────────────────────

export function bufToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return btoa(binary);
}

export function base64ToBuf(b64) {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
}

// ─── Key generation ───────────────────────────────────────────────────────────

async function generateX25519KeyPair() {
  return crypto.subtle.generateKey({ name: "X25519" }, true, [
    "deriveKey",
    "deriveBits",
  ]);
}

async function exportPublicKeyBase64(key) {
  const raw = await crypto.subtle.exportKey("raw", key);
  return bufToBase64(raw);
}

async function keyPairToJwk(keyPair) {
  const [publicKeyJwk, privateKeyJwk] = await Promise.all([
    crypto.subtle.exportKey("jwk", keyPair.publicKey),
    crypto.subtle.exportKey("jwk", keyPair.privateKey),
  ]);
  return { publicKeyJwk, privateKeyJwk };
}

async function jwkToKeyPair(jwks) {
  const [publicKey, privateKey] = await Promise.all([
    crypto.subtle.importKey("jwk", jwks.publicKeyJwk, { name: "X25519" }, true, []),
    crypto.subtle.importKey("jwk", jwks.privateKeyJwk, { name: "X25519" }, true, [
      "deriveKey",
      "deriveBits",
    ]),
  ]);
  return { publicKey, privateKey };
}

// ─── HKDF key derivation ──────────────────────────────────────────────────────

async function deriveSessionKey(sharedSecretBuf, info = "diffract-msg-v1") {
  const hkdfKey = await crypto.subtle.importKey(
    "raw",
    sharedSecretBuf,
    { name: "HKDF" },
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(32),
      info: new TextEncoder().encode(info),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
}

/**
 * Return a human-readable device name based on the user agent.
 */
export function getDeviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Mac/.test(ua)) return "macOS Browser";
  if (/Windows/.test(ua)) return "Windows Browser";
  if (/Linux/.test(ua)) return "Linux Browser";
  return "Browser";
}

export function createAccountCrypto(userId) {
  if (!userId) throw new Error("Missing account ID");
  const sessions = new Map();
  let identity;

  async function transaction(mode, action) {
    const db = await openDb(userId);
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        tx.onabort = () => reject(tx.error);
        const request = action(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request?.result ?? null);
      });
    } finally {
      db.close();
    }
  }

  const dbGet = key => transaction("readonly", store => store.get(key));
  const dbSet = (key, value) => transaction("readwrite", store => store.put(value, key));

  async function loadOrCreateIdentityKeys() {
    const stored = await dbGet("identity");
    if (stored) {
      identity = await jwkToKeyPair(stored);
    } else {
      identity = await generateX25519KeyPair();
      await dbSet("identity", await keyPairToJwk(identity));
    }
  }

  async function getIdentityPublicKeyBase64() {
    if (!identity) await loadOrCreateIdentityKeys();
    return exportPublicKeyBase64(identity.publicKey);
  }

  // ─── Pre-key generation (for X3DH / Signal protocol pre-key bundles) ─────────

  /**
   * Generate a signed pre-key and 10 one-time pre-keys.
   * Returns everything the server needs in the key bundle.
   *
   * Note: In Phase 1 we generate X25519 keys for pre-keys but use a placeholder
   * signature (SHA-256 of the public key bytes) since Ed25519 signing is not
   * in WebCrypto Level 1.  Full Ed25519 support can be added via a WASM shim.
   */
  async function generatePreKeys() {
    const signedPreKeyPair = await generateX25519KeyPair();
    const signedPreKeyRaw = await crypto.subtle.exportKey("raw", signedPreKeyPair.publicKey);

    // Placeholder signature: SHA-256(public_key_bytes) encoded as base64
    const sigBuf = await crypto.subtle.digest("SHA-256", signedPreKeyRaw);
    const signedPreKey = bufToBase64(signedPreKeyRaw);
    const signedPreKeySignature = bufToBase64(sigBuf);

    // Store signed pre-key private key so we can decrypt messages using it
    const spkJwk = await keyPairToJwk(signedPreKeyPair);
    await dbSet("signed_pre_key", spkJwk);

    // One-time pre-keys: generate and store all private keys
    const otpks = [];
    for (let i = 0; i < 10; i++) {
      const kp = await generateX25519KeyPair();
      const raw = await crypto.subtle.exportKey("raw", kp.publicKey);
      const pub = bufToBase64(raw);
      const jwk = await keyPairToJwk(kp);
      await dbSet(`otpk:${pub}`, jwk);
      otpks.push(pub);
    }

    return { signedPreKey, signedPreKeySignature, oneTimePreKeys: otpks };
  }

  // ─── Session management ───────────────────────────────────────────────────────

  // In-memory session key cache: remoteDeviceId → CryptoKey (AES-256-GCM)

  /** Derive (or load) an AES session key for a remote device. */
  async function getOrDeriveSessionKey(remoteDeviceId, remoteIdentityKeyBase64) {
    if (sessions.has(remoteDeviceId)) {
      return sessions.get(remoteDeviceId);
    }

    // Try to load from IndexedDB
    const stored = await dbGet(`session:${remoteDeviceId}`);
    if (stored) {
      const keyBuf = base64ToBuf(stored);
      const aesKey = await crypto.subtle.importKey(
        "raw",
        keyBuf,
        { name: "AES-GCM" },
        false,
        ["encrypt", "decrypt"]
      );
      sessions.set(remoteDeviceId, aesKey);
      return aesKey;
    }

    // No existing session — derive via ECDH
    if (!remoteIdentityKeyBase64) {
      throw new Error(`No session for device ${remoteDeviceId} and no public key supplied`);
    }

    if (!identity) await loadOrCreateIdentityKeys();

    const remoteKeyBuf = base64ToBuf(remoteIdentityKeyBase64);
    const remotePublicKey = await crypto.subtle.importKey(
      "raw",
      remoteKeyBuf,
      { name: "X25519" },
      false,
      []
    );

    const sharedBits = await crypto.subtle.deriveBits(
      { name: "X25519", public: remotePublicKey },
      identity.privateKey,
      256
    );

    const aesKey = await deriveSessionKey(sharedBits);

    // Persist the raw AES key material so we can reconstruct it next session
    const rawAes = await crypto.subtle.exportKey("raw", aesKey);
    await dbSet(`session:${remoteDeviceId}`, bufToBase64(rawAes));

    sessions.set(remoteDeviceId, aesKey);
    return aesKey;
  }

  // ─── Message encryption / decryption ─────────────────────────────────────────

  /**
   * Encrypt `plaintext` for each recipient device in `keyBundles`.
   *
   * @param {string} plaintext
   * @param {Array<{device_id, identity_key}>} keyBundles
   * @returns {Array<{device_id, encrypted_content, nonce}>}
   */
  async function encryptForDevices(plaintext, keyBundles) {
    const encoder = new TextEncoder();
    const plaintextBytes = encoder.encode(plaintext);
    const results = [];

    for (const bundle of keyBundles) {
      const sessionKey = await getOrDeriveSessionKey(
        bundle.device_id,
        bundle.identity_key
      );

      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipherBuf = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        sessionKey,
        plaintextBytes
      );

      results.push({
        device_id: bundle.device_id,
        encrypted_content: bufToBase64(cipherBuf),
        nonce: bufToBase64(iv),
      });
    }

    return results;
  }

  /**
   * Decrypt a message received for this device.
   *
   * @param {string} encryptedContentBase64
   * @param {string} nonceBase64
   * @param {string} senderDeviceId
   * @param {string} senderIdentityKeyBase64  — required on first message from a device
   * @returns {string} plaintext
   */
  async function decryptMessage(
    encryptedContentBase64,
    nonceBase64,
    senderDeviceId,
    senderIdentityKeyBase64
  ) {
    const sessionKey = await getOrDeriveSessionKey(
      senderDeviceId,
      senderIdentityKeyBase64
    );

    const iv = new Uint8Array(base64ToBuf(nonceBase64));
    const cipherBuf = base64ToBuf(encryptedContentBase64);

    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      sessionKey,
      cipherBuf
    );

    return new TextDecoder().decode(plainBuf);
  }

  /**
   * Pre-load a session key from a key bundle (call this when fetching key bundles,
   * so the first send is not delayed by ECDH).
   */
  async function preloadSession(deviceId, identityKeyBase64) {
    await getOrDeriveSessionKey(deviceId, identityKeyBase64);
  }

  // ─── Recovery code export / import ───────────────────────────────────────────

  /**
   * Export the current identity key pair + device_id as a base64-encoded JSON blob.
   *
   * Why include device_id:
   *   Message ciphertexts are stored in `message_device_ciphertexts` keyed by
   *   device_id. When a new device imports this code and re-registers, it gets a
   *   different device_id. By keeping the old device_id we can still pass it to the
   *   REST API (`?device_id=<old>`) and retrieve the correct ciphertexts.
   *
   * ECDH commutativity guarantees that any session derived as ECDH(priv, B.pub)
   * on the old device produces the same key on the new device (same priv), so
   * decryption will succeed once sessions are re-derived from bundle fetches.
   */
  async function exportIdentityKey() {
    if (!identity) await loadOrCreateIdentityKeys();
    const jwks = await keyPairToJwk(identity);
    const deviceId = await dbGet("device_id");
    return btoa(JSON.stringify({ ...jwks, userId, deviceId: deviceId || null }));
  }

  async function replaceIdentity(pair, historyId) {
    const jwks = await keyPairToJwk(pair);
    await transaction("readwrite", store => {
      store.clear();
      store.put(jwks, "identity");
      if (historyId) store.put(historyId, "history_device_id");
    });
    identity = pair;
    sessions.clear();
  }

  async function importIdentityKey(base64) {
    const parsed = JSON.parse(atob(base64));
    if (parsed.userId && parsed.userId !== userId) throw new Error("Invalid recovery key");
    await replaceIdentity(await jwkToKeyPair(parsed), parsed.deviceId);
  }

  async function getKeyFingerprint() {
    if (!identity) await loadOrCreateIdentityKeys();
    const jwk = await crypto.subtle.exportKey("jwk", identity.publicKey);
    return jwk.x.slice(0, 16);
  }

  return {
    loadOrCreateIdentityKeys, getIdentityPublicKeyBase64, generatePreKeys,
    encryptForDevices, decryptMessage, preloadSession,
    exportIdentityKey, importIdentityKey, getKeyFingerprint,
    regenerateIdentityKey: async () => replaceIdentity(await generateX25519KeyPair()),
    loadDeviceId: () => dbGet("device_id"),
    storeDeviceId: id => dbSet("device_id", id),
    loadHistoryDeviceId: () => dbGet("history_device_id"),
    loadHistorySnapshot: () => dbGet("history_snapshot"),
    storeHistorySnapshot: snapshot => dbSet("history_snapshot", snapshot),
    loadMediaIndex: chatId => dbGet("media:" + chatId),
    storeMediaIndex: (chatId, entries) => dbSet("media:" + chatId, entries),
  };
}
