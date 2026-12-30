// One observer for all published messages and posts. Intersection with the
// viewport also accounts for clipping by nested scroll containers.
const maxActive = 8;
const registrations = new Map();
const visible = new Set();
const active = new Set();
let observer;

function schedule() {
  for (const entry of visible) {
    if (active.size >= maxActive) break;
    if (active.has(entry) || entry.failed || !entry.enabled) continue;
    active.add(entry);
    entry.update("active");
  }
}

function intersections(changes) {
  for (const change of changes) {
    const entry = registrations.get(change.target);
    if (!entry) continue;
    if (change.isIntersecting) {
      visible.add(entry);
      if (!active.has(entry)) entry.update(entry.enabled ? "waiting" : "preview");
    } else {
      visible.delete(entry);
      active.delete(entry);
      entry.update("hidden");
    }
  }
  schedule();
}

export function observeDocument(element, update) {
  const entry = { update, failed: false, enabled: false };
  registrations.set(element, entry);
  observer ??= new IntersectionObserver(intersections);
  observer.observe(element);
  return {
    setEnabled(enabled) {
      if (enabled === entry.enabled) return;
      entry.enabled = enabled;
      if (!enabled) active.delete(entry);
      if (visible.has(entry)) update(enabled ? "waiting" : "preview");
      schedule();
    },
    fail() {
      entry.failed = true;
      active.delete(entry);
      schedule();
    },
    run() {
      entry.enabled = true;
      entry.failed = false;
      if (!visible.has(entry) || active.has(entry)) return;
      // Only a deliberate user action preempts another visible document.
      if (active.size >= maxActive) {
        const oldest = active.values().next().value;
        active.delete(oldest);
        // Keep existing waiters ahead of the displaced document.
        visible.delete(oldest);
        visible.add(oldest);
        oldest.update("waiting");
      }
      active.add(entry);
      update("active");
    },
    dispose() {
      observer.unobserve(element);
      registrations.delete(element);
      visible.delete(entry);
      active.delete(entry);
      schedule();
    },
  };
}
