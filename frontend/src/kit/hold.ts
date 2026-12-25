// A long press, for a menu or a drag (from ha-integration-kit; do not edit, `mise run kit:update`
// replaces frontend/src/kit/).
//
//   import { hold } from "./kit/hold.js";
//   html`<li @pointerdown=${(ev: PointerEvent) => hold(ev, { onHold: () => this.openMenu(item) })}>`
//
// iOS has no event for it. While held, the page does not scroll, and the browser's menu, text
// selection and the click after the lift are suppressed. Taps, scrolls and the mouse are unaffected.
// The element needs these styles, or iOS selects its text and shows its own menu:
//
//   -webkit-touch-callout: none; -webkit-user-select: none; user-select: none;

import { forwardHaptic } from "./ha/internal/haptics.js";

// Safari ignores a listener added after the touch began, so this one is always there. That is why
// ./kit/index.js does not export this file: only panels that use it get the listener.
let holding = false;
window.addEventListener(
  "touchmove",
  (ev) => {
    if (!holding) return;
    if (ev.cancelable) ev.preventDefault(); // no scrolling
    ev.stopPropagation(); // nor dragging a bottom sheet
  },
  { capture: true, passive: false },
);

const SLOP = 10; // px a finger may move before the hold
const AFTER = 400; // ms in which the lift's click can come

export interface HoldOptions {
  /** The press became a hold. */
  onHold?: () => void;
  /** The held finger moved. */
  onMove?: (ev: PointerEvent) => void;
  /** The held finger was lifted. `dropped` is false when the browser cancelled the touch, such as for
   * a system gesture: undo the drag. */
  onEnd?: (dropped: boolean, ev: PointerEvent) => void;
  /** Milliseconds; 450 by default. */
  delay?: number;
}

/** Follows the press that `ev`, a pointerdown, starts. */
export function hold(ev: PointerEvent, { onHold, onMove, onEnd, delay = 450 }: HoldOptions): void {
  if (ev.pointerType === "mouse" || !ev.isPrimary) return;
  const { pointerId, clientX, clientY } = ev;
  const target = ev.composedPath().find((node) => node instanceof HTMLElement); // not an icon's svg
  let held = false;
  const during = new AbortController();
  const until = new AbortController(); // for the menu and the click: outlives the press
  const swallow = (e: Event): void => {
    e.preventDefault();
    e.stopPropagation();
  };
  const end = (e: PointerEvent, dropped: boolean): void => {
    clearTimeout(timer);
    during.abort();
    holding = false;
    if (!held) return until.abort();
    window.addEventListener("click", swallow, { capture: true, once: true, signal: until.signal });
    setTimeout(() => until.abort(), AFTER);
    onEnd?.(dropped, e);
  };
  const timer = setTimeout(() => {
    held = holding = true;
    // Home Assistant's apps vibrate on the event, browsers on Android on the call
    if (target) forwardHaptic(target, "medium");
    if (!("externalApp" in window || "externalAppV2" in window)) navigator.vibrate?.(12);
    onHold?.();
  }, delay);

  const on = { capture: true, signal: during.signal };
  window.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerId !== pointerId) return;
      if (held) onMove?.(e);
      else if (Math.hypot(e.clientX - clientX, e.clientY - clientY) > SLOP) end(e, false);
    },
    on,
  );
  window.addEventListener("pointerup", (e) => e.pointerId === pointerId && end(e, true), on);
  window.addEventListener("pointercancel", (e) => e.pointerId === pointerId && end(e, false), on);
  window.addEventListener("selectstart", (e) => held && e.preventDefault(), on);
  window.addEventListener("contextmenu", swallow, { capture: true, signal: until.signal });
}
