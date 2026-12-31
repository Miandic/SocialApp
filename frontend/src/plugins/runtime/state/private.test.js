import test from "node:test";
import assert from "node:assert/strict";
import { privateState } from "./private.js";

// Keep the device key exchange outside this unit. The encrypted-chat browser
// suite exercises the real device registration, wrapping and delivery.
function fixture() {
  const members = [{ user_id: "me" }, { user_id: "peer" }];
  const secrets = new Map();
  const keys = {
    async encryptForDevices(secret, devices) {
      return devices.map(({ device_id }) => {
        const label = crypto.randomUUID();
        secrets.set(label, secret);
        return { device_id, encrypted_content: label };
      });
    },
    async decryptMessage(label) { return secrets.get(label); },
  };
  const load = async user => [{ device_id: user }, { device_id: user + "2" }];
  return userId => privateState({ device: { id: userId, verified: true }, keys, members },
    "message", userId.startsWith("me") ? "me" : "peer", load);
}

test("encrypted values round trip between devices and are bound to insertion and key", async () => {
  const device = fixture();
  const record = { key: "secret-key", path: ["a"] };
  const stored = await device("me")({ op: "personal.set", ...record, value: "private-level" }, wire => wire);
  assert.deepEqual(stored.value.keys.map(item => item.device_id), ["me", "me2"]);
  assert.ok(!JSON.stringify(stored).includes("secret-key"));
  assert.ok(!JSON.stringify(stored).includes("private-level"));
  const load = (id, fields = {}) => device(id)({ ...record, op: "personal.get", ...fields },
    () => ({ value: structuredClone(stored.value) }));
  assert.equal((await load("me2")).value, "private-level");
  await assert.rejects(load("peer"), /KEY_UNAVAILABLE/);
  await assert.rejects(load("me", { key: "other" }), /KEY_UNAVAILABLE/);
  await assert.rejects(load("me", { path: ["b"] }), /KEY_UNAVAILABLE/);
});

test("shared events and snapshots require the original actor and cursor", async () => {
  const device = fixture();
  const seal = (op, value) => device("me")({ op, through: 3, path: [], value }, wire => wire.value);
  const event = await seal("events.append", { type: "move", data: 4 });
  const snapshot = await seal("events.compact", "x".repeat(150000));
  const read = (userId, through) => device("peer")({ op: "events.read", path: [] },
    () => ({ events: [{ userId, value: event }], snapshot: { through, value: snapshot } }));
  const page = await read("me", 3);
  assert.equal(page.snapshot.value.length, 150000);
  assert.equal(page.events[0].value.data, 4);
  await assert.rejects(read("peer", 3), /KEY_UNAVAILABLE/);
  await assert.rejects(read("me", 5), /KEY_UNAVAILABLE/);
});
