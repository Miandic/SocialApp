export const INLINE_HEIGHT = 380;

export function visibleArea() {
  const visual = window.visualViewport;
  return {
    left: visual?.offsetLeft ?? 0, top: visual?.offsetTop ?? 0,
    width: visual?.width ?? document.documentElement.clientWidth,
    height: visual?.height ?? document.documentElement.clientHeight,
  };
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const valid = value => value === undefined || (Number.isFinite(value) && value > 0);

export function validSize({ width, height }) {
  return valid(width) && valid(height);
}

// Anchor coordinates are always local to the original frame. Only the shell
// knows its page position and the visible area above an on-screen keyboard.
export function popupAnchor({ anchor, placement = "bottom" }, frame) {
  if (!["top", "bottom", "left", "right"].includes(placement)) return null;
  if (!anchor) return { x: frame.width / 2, y: frame.height / 2, placement };
  const { x, y, width, height } = anchor;
  if (![x, y, width, height].every(Number.isFinite) || width < 0 || height < 0) return null;
  if (x + width < 0 || y + height < 0 || x > frame.width || y > frame.height) return null;
  return {
    x: clamp(x + width / 2, 0, frame.width),
    y: clamp(y + height / 2, 0, frame.height),
    dx: Math.min(width, frame.width) / 2,
    dy: Math.min(height, frame.height) / 2,
    placement,
  };
}

function beside(center, radius, length, start, end, before) {
  const low = center - radius - 6 - length;
  const high = center + radius + 6;
  if (before && low >= start) return low;
  if (!before && high + length <= end) return high;
  return low - start > end - high - length ? low : high;
}

export function overlayRect(request, frame, screen, minWidth = 120) {
  const popup = request.mode === "popup";
  const gap = screen.width < 600 ? 8 : 16;
  const left = screen.left + gap;
  const top = screen.top + gap + (popup ? 0 : 44);
  const spaceX = Math.max(1, screen.width - 2 * gap);
  const spaceY = Math.max(1, screen.height - gap - (top - screen.top));
  const width = clamp(request.width ?? (popup ? 300 : 1120), minWidth, Math.min(spaceX, popup ? 440 : 1280));
  const height = clamp(request.height ?? (popup ? 240 : 800), 64, Math.min(spaceY, popup ? 480 : 960));
  const right = left + spaceX;
  const bottom = top + spaceY;
  if (!popup) return { left: left + (spaceX - width) / 2, top: top + (spaceY - height) / 2, width, height };
  const { x, y, dx = 0, dy = 0, placement } = request.anchor;
  const cx = frame.left + x;
  const cy = frame.top + y;
  const vertical = placement === "top" || placement === "bottom";
  return {
    left: clamp(vertical ? cx - width / 2 : beside(cx, dx, width, left, right, placement === "left"), left, right - width),
    top: clamp(vertical ? beside(cy, dy, height, top, bottom, placement === "top") : cy - height / 2, top, bottom - height),
    width, height,
  };
}
