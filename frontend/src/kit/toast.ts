// A short message at the bottom of the screen, with an optional action such as Undo (from
// ha-integration-kit; do not edit, `mise run kit:update` replaces frontend/src/kit/).
//
//   this.showToast({ text: "Deleted", action: { label: "Undo", run: () => this.undo(id) } });
//
// In a KitPanel; any other element of the integration calls showToast(this, {...}).
//
// Home Assistant's own toasts are outside the panel, so an open dialog of the panel makes them
// inert. This one is a popover, above everything on the page, and while one of the kit's
// ha-dialogs or bottom sheets is open it is inside the topmost one, so its button works there too.
// Another modal element, such as a wa-drawer, says with setModalOpen(element, open) that it is one.

import { mdiClose } from "@mdi/js";
import { css, html, LitElement, nothing } from "lit";

import { errorText } from "./errors.js";
import { getTopModal, setModalOpen, subscribeOpenModals } from "./ha/internal/open-modals.js";
import "./wa-icon.js";

declare const __KIT_WA_PREFIX__: string;

export interface Toast {
  text: string;
  /** A button; the toast closes when it is used. What run() throws is shown as an error. */
  action?: { label: string; run: () => unknown };
  /** Something failed: in the error colour, read out at once, and shown longer. */
  error?: boolean;
  /** Milliseconds; 6 s by default, 10 s for an error. */
  duration?: number;
  /** The close button's name for screen readers (shown without an action). */
  closeLabel?: string;
}

const DURATION = 6000;
const DURATION_ERROR = 10000;

/** The panel a node is in, if any: the element Home Assistant gives these. */
function panelOf(node: Node | null): Element | undefined {
  for (let at = node; at; at = at.parentNode ?? (at as ShadowRoot).host ?? null) {
    if (at instanceof Element && "hass" in at && "narrow" in at && "panel" in at) return at;
  }
  return undefined;
}

export class KitToast extends LitElement {
  static properties = { toast: { state: true } };

  static styles = css`
    :host {
      position: fixed;
      height: fit-content; /* with a top given, the bottom no longer counts */
      inset: var(--kit-toast-top, auto) var(--_right, 0px) calc(var(--kit-toast-bottom, 24px) + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))) var(--_left, 0px);
      z-index: 30;
      width: fit-content;
      max-width: min(560px, calc(100vw - var(--_left, 0px) - var(--_right, 0px) - 32px));
      margin: 0 auto;
      padding: 0;
      border: 0;
      overflow: visible;
      background: none;
      font-family: var(--ha-font-family-body, Roboto, sans-serif);
    }
    .toast {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 48px;
      box-sizing: border-box;
      padding: 4px 8px 4px 16px;
      border-radius: 8px;
      background: var(--primary-text-color, #212121);
      color: var(--primary-background-color, #fff);
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.3);
      font-size: 14px;
      line-height: 20px;
    }
    .toast.error {
      background: color-mix(in srgb, var(--error-color, #db4437) 90%, #000); /* for the contrast */
      color: #fff;
    }
    /* before the text is there: on the page for screen readers, not to be seen */
    .toast.empty {
      opacity: 0;
      pointer-events: none;
    }
    .text {
      flex: 1;
      min-width: 0;
      padding: 8px 0;
      overflow-wrap: anywhere;
    }
    button {
      flex: none;
      min-width: 40px;
      min-height: 40px;
      padding: 0 12px;
      border: 0;
      border-radius: 20px;
      background: none;
      color: inherit;
      font: inherit;
      font-weight: 700;
      cursor: pointer;
    }
    button.close {
      display: grid;
      place-items: center;
      padding: 0;
      font-size: 20px;
    }
    button:hover {
      background: color-mix(in srgb, currentColor 14%, transparent);
    }
    button:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: -2px;
    }
  `;

  declare toast: Toast | undefined;

  /** Where it is when no dialog is open: the shadow root of the panel, or of the element that
   * showed it when that is in none. */
  home?: ParentNode & Node;

  private _timer?: ReturnType<typeof setTimeout>;
  private _shown = 0;
  private _open = false; // from open() on, a frame before the text is there
  private _failed: Toast[] = []; // of actions, while a newer toast was shown: they come after it

  constructor() {
    super();
    this.addEventListener("pointerleave", () => this._start());
    this.addEventListener("focusout", () => this._start());
    // a bottom sheet around it would follow the finger
    this.addEventListener("touchstart", (ev) => ev.stopPropagation(), { passive: true });
  }

  /** Pointed at or focused. Asked when its time is up, not kept from events: a toast can come
   * under a pointer that does not move, and lose it without an event. On a touch screen what was
   * tapped last stays :hover, so there it does not count. */
  private get _held(): boolean {
    const pointed = matchMedia("(hover: hover)").matches && this.matches(":hover");
    return pointed || Boolean(this.shadowRoot?.activeElement);
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.popover = "manual";
  }

  async open(toast: Toast): Promise<void> {
    this._clear();
    const shown = this._shown;
    this._open = true;
    this.place();
    // A frame with empty live regions first: screen readers read what changes in one.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (shown !== this._shown) return; // closed, or another one since
    this.toast = toast;
    this._start();
  }

  close(): void {
    this._clear();
    const failed = this._failed.shift();
    if (failed && this.home?.isConnected) void this.open(failed);
  }

  /** Closes it, and forgets what would come after it. */
  dismiss(): void {
    this._failed = [];
    this.close();
  }

  private _clear(): void {
    this._shown++;
    this._open = false;
    clearTimeout(this._timer);
    this.toast = undefined;
    if (this.isConnected) this.hidePopover?.();
  }

  /** Into the topmost open dialog, or back home; and above what opened since. */
  place(): void {
    let modal = getTopModal();
    while (modal && !modal.isConnected) {
      setModalOpen(modal, false); // removed while it was open
      modal = getTopModal();
    }
    const parent = modal ?? this.home;
    if (!parent) return;
    if (this.parentNode !== parent) {
      parent.append(this);
      this._start();
    }
    if (!this.isConnected) return;
    // over the panel, beside Home Assistant's sidebar; a dialog is in the middle of the window
    const over = modal ? undefined : panelOf(parent)?.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    this.style.setProperty("--_left", `${over ? Math.max(0, over.left) : 0}px`);
    this.style.setProperty("--_right", `${over ? Math.max(0, width - over.right) : 0}px`);
    // an old browser without popovers shows it where it is, as a fixed element
    this.hidePopover?.();
    this.showPopover?.();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    // Moved into or out of a dialog, or with its panel, which hides a popover; or gone with a
    // dialog the panel no longer renders, which it outlives; or gone with its panel.
    queueMicrotask(() => {
      if (this._open && this.home?.isConnected) this.place();
      else if (!this.isConnected) this.dismiss();
    });
  }

  private _start(): void {
    clearTimeout(this._timer);
    if (!this.toast) return;
    const { duration, error } = this.toast;
    this._timer = setTimeout(
      () => (this._held ? this._start() : this.close()),
      duration ?? (error ? DURATION_ERROR : DURATION),
    );
  }

  private async _act(): Promise<void> {
    const { action, closeLabel } = this.toast ?? {};
    this.close();
    try {
      await action?.run();
    } catch (err) {
      const failed = { text: errorText(err), error: true, closeLabel };
      if (this._open) this._failed.push(failed);
      else if (this.home?.isConnected) await this.open(failed);
    }
  }

  render() {
    const { text, error, action, closeLabel } = this.toast ?? {};
    return html`<div class="toast ${error ? "error" : ""} ${this.toast ? "" : "empty"}">
      <span class="text">
        <span role="status">${error ? nothing : text}</span>
        <span role="alert">${error ? text : nothing}</span>
      </span>
      ${action
        ? html`<button class="action" type="button" @click=${this._act}>${action.label}</button>`
        : html`<button class="close" type="button" aria-label=${closeLabel || "Close"} @click=${this.close}>
            <wa-icon .path=${mdiClose}></wa-icon>
          </button>`}
    </div>`;
  }
}

const tag = `${__KIT_WA_PREFIX__}kit-toast`;
if (!customElements.get(tag)) customElements.define(tag, KitToast);

let current: KitToast | undefined;
subscribeOpenModals(() => {
  // a dialog says it opens just before it does: a frame later the toast goes above it
  requestAnimationFrame(() => {
    if (current?.toast && current.home?.isConnected) current.place();
  });
});

/** Shows a toast for an element of the integration, in place of the one shown before. It goes
 * when its time is up (not while it is pointed at or focused), when its button is used, or with
 * the panel. The element has to be on the page: when the change can remove it, such as a row of a
 * list, give the panel. */
export function showToast(host: HTMLElement, toast: Toast): void {
  current ??= document.createElement(tag) as KitToast;
  current.home = panelOf(host)?.shadowRoot ?? host.shadowRoot ?? host;
  void current.open(toast);
}

/** Closes the toast, if one is shown. */
export function closeToast(): void {
  current?.dismiss();
}
