// Included in the fixed bootstrap, including when user scripts are disabled.
function createContainer(port, action) {
  let mode = "inline";
  let bounds = Object.freeze({ width: innerWidth, height: innerHeight });
  const modes = new Set();
  const sizes = new Set();

  function subscribe(set, listener) {
    set.add(listener);
    return () => set.delete(listener);
  }

  port.addEventListener("message", ({ data }) => {
    if (data.type !== "containerState") return;
    const modeChanged = mode !== data.mode;
    const resized = bounds.width !== data.width || bounds.height !== data.height;
    mode = data.mode;
    bounds = Object.freeze({ width: data.width, height: data.height });
    if (modeChanged) for (const listener of modes) listener(mode);
    if (resized) for (const listener of sizes) listener(bounds);
  });

  function request(operation, { width, height, placement, anchor } = {}) {
    const rect = anchor?.getBoundingClientRect();
    return action({
      action: "container", operation, width, height, placement,
      anchor: rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    });
  }

  return Object.freeze({
    getBounds: () => bounds,
    getMode: () => mode,
    onResize: listener => subscribe(sizes, listener),
    onModeChange: listener => subscribe(modes, listener),
    resize: options => request("resize", options),
    popup: options => request("popup", options),
    expand: options => request("expanded", options),
    restore: () => request("restore"),
  });
}
