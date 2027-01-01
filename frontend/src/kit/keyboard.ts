// Room for the phone's keyboard (from ha-integration-kit; do not edit, `mise run kit:update`
// replaces frontend/src/kit/).
//
//   class MyCard extends LitElement {
//     private keyboard = new KeyboardController(this);
//   }
//
// On iOS and newer Android browsers the keyboard covers the page without resizing it. While a field in
// the element is focused, its --safe-area-inset-bottom is the covered height, which dialogs, sheets,
// toasts and bars already keep clear of. KitPanel uses one.

import type { ReactiveController, ReactiveControllerHost } from "lit";

// the least it is, as in Home Assistant
const HOME_BAR = "var(--app-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))";
/** The inset, and the variables Home Assistant derives from it on the page's root, where this inset
 * does not reach. */
const insets = (covered: number): Record<string, string> => ({
  "--safe-area-inset-bottom": `max(${covered}px, ${HOME_BAR})`,
  "--safe-area-inset-y": "calc(var(--safe-area-inset-top, 0px) + var(--safe-area-inset-bottom))",
  "--safe-area-offset-top": "calc(max(var(--safe-area-inset-top, 0px) - var(--safe-area-inset-bottom), 0px) / 2)",
  "--safe-area-offset-bottom": "calc(max(var(--safe-area-inset-bottom) - var(--safe-area-inset-top, 0px), 0px) / 2)",
  "--safe-height": "calc(100vh - var(--safe-area-inset-top, 0px) - var(--safe-area-inset-bottom))",
});
const NO_KEYBOARD = ["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"];

/** The focused text field in `host`, also inside nested elements. */
function typedIn(host: HTMLElement): HTMLElement | null {
  let at = host.ownerDocument.activeElement;
  let inside = false;
  while (at) {
    inside ||= host.contains(at);
    const next: Element | null = at.shadowRoot?.activeElement ?? null;
    if (!next) break;
    at = next;
  }
  if (!inside || !(at instanceof HTMLElement)) return null;
  const text = at instanceof HTMLInputElement ? !NO_KEYBOARD.includes(at.type) : at instanceof HTMLTextAreaElement;
  return text || at.isContentEditable ? at : null;
}

export class KeyboardController implements ReactiveController {
  private readonly host: ReactiveControllerHost & HTMLElement;
  private covered = 0;
  private before: Record<string, string> = {};
  private field: HTMLElement | null = null;
  private frame = 0;

  constructor(host: ReactiveControllerHost & HTMLElement) {
    this.host = host;
    host.addController(this);
  }

  hostConnected(): void {
    window.visualViewport?.addEventListener("resize", this.update);
    window.visualViewport?.addEventListener("scroll", this.update);
    this.host.addEventListener("focusin", this.later);
    this.host.addEventListener("focusout", this.later);
  }

  hostDisconnected(): void {
    window.visualViewport?.removeEventListener("resize", this.update);
    window.visualViewport?.removeEventListener("scroll", this.update);
    this.host.removeEventListener("focusin", this.later);
    this.host.removeEventListener("focusout", this.later);
    cancelAnimationFrame(this.frame);
    this.set(0);
  }

  // a frame later: between two fields nothing is focused
  private readonly later = (): void => {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(this.update);
  };

  private readonly update = (ev?: Event | number): void => {
    const view = window.visualViewport;
    const field = typedIn(this.host);
    // zooming in makes the visual viewport smaller too
    const typing = view && field && view.scale < 1.01;
    const { clientHeight } = this.host.ownerDocument.documentElement;
    const covered = typing ? Math.max(0, Math.round(clientHeight - view.offsetTop - view.height)) : 0;
    // not when the user scrolls away from the field
    const moved = ev instanceof Event && ev.type === "scroll";
    const show = covered && (field !== this.field || (covered > this.covered && !moved));
    this.field = field;
    this.set(covered);
    if (show) field?.scrollIntoView({ block: "nearest" });
  };

  private set(covered: number): void {
    if (covered === this.covered) return;
    const { style } = this.host;
    const values = Object.entries(insets(covered));
    if (!this.covered) this.before = Object.fromEntries(values.map(([name]) => [name, style.getPropertyValue(name)]));
    this.covered = covered;
    for (const [name, value] of values) {
      const now = covered ? value : this.before[name];
      if (now) style.setProperty(name, now);
      else style.removeProperty(name);
    }
  }
}
