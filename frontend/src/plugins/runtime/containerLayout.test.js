import test from "node:test";
import assert from "node:assert/strict";
import { overlayRect, popupAnchor, validSize } from "./containerLayout.js";

const screen = { left: 10, top: 20, width: 360, height: 480 };
const frame = { left: 20, top: 40, width: 320, height: 260 };

test("popup flips at the top and stays inside the visual viewport on both axes", () => {
  const anchor = popupAnchor({ placement: "top", anchor: { x: 290, y: 0, width: 30, height: 40 } }, frame);
  const rect = overlayRect({ mode: "popup", anchor, width: 240, height: 330 }, frame, screen);
  assert.deepEqual(rect, { left: 122, top: 86, width: 240, height: 330 });
});

test("oversized requests leave room for the host's close control and screen margins", () => {
  const result = overlayRect({ mode: "expanded", width: 1e6, height: 1e6 }, frame, screen);
  assert.deepEqual(result, { left: 18, top: 72, width: 344, height: 420 });
  assert.equal(validSize({ width: NaN }), false);
  assert.equal(validSize({ height: -42 }), false);
  assert.equal(validSize({ width: Infinity }), false);
  assert.equal(popupAnchor({ placement: "fixed" }, frame), null);
  assert.equal(popupAnchor({ anchor: { x: -250, y: 50, width: 12, height: 12 } }, frame), null);
});
