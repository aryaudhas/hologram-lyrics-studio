/*
  Background ticker for Hologram Lyrics Studio.

  Chrome pauses requestAnimationFrame and slows page timers in hidden tabs.
  Timers in a dedicated worker keep running, so the page uses this worker for:
    - the main loop tick (every 33 ms),
    - short waits in the USB sender (chunk gaps, ACK timeouts).
*/
let tickTimer = null;
const waits = new Map();

self.onmessage = (e) => {
  const m = e.data || {};
  if (m.type === "start") {
    if (tickTimer === null) {
      tickTimer = setInterval(() => self.postMessage({ type: "tick" }), Math.max(10, m.ms || 33));
    }
  } else if (m.type === "wait") {
    const id = m.id;
    const timer = setTimeout(() => {
      waits.delete(id);
      self.postMessage({ type: "done", id });
    }, Math.max(0, m.ms || 0));
    waits.set(id, timer);
  } else if (m.type === "cancel") {
    const timer = waits.get(m.id);
    if (timer !== undefined) {
      clearTimeout(timer);
      waits.delete(m.id);
    }
  }
};
