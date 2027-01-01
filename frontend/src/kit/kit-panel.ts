// A sidebar panel's base element (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
//
//   export class MyPanel extends KitPanel {
//     static properties = { value: { state: true } };
//     declare value?: number;
//     protected async firstHass() { this.value = (await this.callWS<{ value: number }>({ type: "my/get" })).value; }
//     protected renderContent() { return html`${this.value ?? "…"}`; }
//   }
//
// Home Assistant sets hass, narrow, panel and route before the element is attached, and hass
// again on every state change. KitPanel draws the toolbar (with the menu button that opens the
// sidebar on narrow screens), calls firstHass() once when hass is first set, reloads (reconnected())
// when the connection comes back after a drop, shows errors, keeps subscribe()'s live updates
// while it is on the page, and sets the theme variables the page lacks (ThemeController).
// navigate() changes the address, only while it is the panel's; addressChanged() gets each one.
//
// The toolbar, left to right: renderToolbarStart() (the menu button; override it for a back
// button, or add after super.renderToolbarStart()), heading() (text or a template), then
// renderActions() (icon buttons, a menu). renderTabs() is a row under it (a tab group),
// renderBottom() one at the bottom of a panel that fills the screen (static fill).
// Override render() only for a layout of its own; renderToolbar() is the whole toolbar.

import {
  css,
  type CSSResultGroup,
  type CSSResultOrNative,
  html,
  LitElement,
  nothing,
  type PropertyDeclarations,
  type PropertyValues,
} from "lit";

import { language, type Loc, loc, timeZone } from "./dates.js";
import { errorText } from "./errors.js";
import { KeyboardController } from "./keyboard.js";
import { Subscriptions } from "./subscriptions.js";
import { ThemeController } from "./theme-controller.js";
import { showToast, type Toast } from "./toast.js";
import type { HomeAssistant, PanelInfo, WsMessage } from "./types.js";

/** Nothing to draw: a hook left as it is. */
const empty = (part: unknown): boolean => part === nothing || part == null || part === "";

export { errorText } from "./errors.js";

/** The layout of a panel with `static fill`, kept when a panel replaces `styles`. */
const FILL = css`
  :host([fill]) {
    display: flex;
    flex-direction: column;
    position: relative;
    box-sizing: border-box;
    height: calc(100dvh - var(--_top, 0px));
    overflow: hidden;
    /* as Home Assistant pads a panel: the sidebar takes the inset on its side */
    --kit-inset-top: var(--safe-area-inset-top, 0px);
    --kit-inset-right: var(--safe-area-content-inset-right, var(--safe-area-inset-right, 0px));
    --kit-inset-bottom: var(--safe-area-inset-bottom, 0px);
    --kit-inset-left: var(--safe-area-content-inset-left, var(--safe-area-inset-left, 0px));
  }
`;

export abstract class KitPanel extends LitElement {
  // Typed as PropertyDeclarations so subclasses can declare their own (Lit merges them).
  static properties: PropertyDeclarations = {
    hass: { attribute: false },
    narrow: { type: Boolean, reflect: true }, // for styles: :host([narrow])
    panel: { attribute: false },
    route: { attribute: false },
    error: { state: true },
  };

  declare hass?: HomeAssistant;
  declare narrow: boolean;
  declare panel?: PanelInfo;
  declare route?: { prefix: string; path: string };
  declare error: string;

  /** true: the panel fills the screen, edge to edge, and scrolls inside itself. Keep your own bars
   * clear of the notch and the home bar with --kit-inset-top, -right, -bottom and -left. */
  static fill = false;

  private _started = false;

  constructor() {
    super();
    this.narrow = false;
    this.error = "";
  }

  protected static finalizeStyles(styles?: CSSResultGroup): CSSResultOrNative[] {
    return [...(this.fill ? [FILL] : []), ...super.finalizeStyles(styles)];
  }

  // Typed as CSSResultGroup so subclasses can add theirs: [KitPanel.styles, css`...`].
  static styles: CSSResultGroup = css`
    :host {
      display: block;
      height: 100%;
      background: var(--primary-background-color);
      color: var(--primary-text-color);
      font-family: var(--ha-font-family-body, Roboto, sans-serif);
    }
    :host([fill]) :is(.toolbar, .tabs) {
      flex: none;
    }
    :host([fill]) main {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    .toolbar {
      display: flex;
      align-items: center;
      height: calc(var(--header-height, 56px) + var(--kit-inset-top, 0px));
      padding: var(--kit-inset-top, 0px) calc(12px + var(--kit-inset-right, 0px)) 0 calc(12px + var(--kit-inset-left, 0px));
      box-sizing: border-box;
      background: var(--app-header-background-color, var(--primary-background-color));
      color: var(--app-header-text-color, var(--primary-text-color));
      border-bottom: var(--app-header-border-bottom, none);
      font-size: 20px;
    }
    .toolbar .title {
      margin-left: 12px;
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .toolbar .actions {
      display: flex;
      flex: none;
      align-items: center;
      gap: 4px;
    }
    .tabs {
      background: var(--app-header-background-color, var(--primary-background-color));
      color: var(--app-header-text-color, var(--primary-text-color));
      border-bottom: var(--app-header-border-bottom, none);
      padding: 0 var(--kit-inset-right, 0px) 0 var(--kit-inset-left, 0px);
    }
    main {
      padding: 16px calc(24px + var(--kit-inset-right, 0px)) calc(16px + var(--_end, var(--kit-inset-bottom, 0px)))
        calc(24px + var(--kit-inset-left, 0px));
    }
    main.above {
      --_end: 0px; /* the row below it has the home bar's space */
    }
    .bottom {
      flex: none;
      padding: 0 var(--kit-inset-right, 0px) var(--kit-inset-bottom, 0px) var(--kit-inset-left, 0px);
      background: var(--card-background-color);
      border-top: 1px solid var(--divider-color);
    }
    .error {
      color: var(--error-color);
    }
  `;

  /** The user's language (for translator() and the format functions). */
  protected get language(): string {
    return language(this.hass);
  }

  /** The time zone to show times in (the server's, or the browser's as the profile says). */
  protected get timeZone(): string | undefined {
    return timeZone(this.hass);
  }

  /** Language, time zone and 12/24 hours, for formatDate/Time/DateTime. */
  protected get loc(): Loc {
    return loc(this.hass);
  }

  /** The toolbar's title: the panel's sidebar title by default; text or a template. */
  protected heading(): unknown {
    return this.panel?.title ?? "";
  }

  /** The toolbar's start: Home Assistant's menu button (opens the sidebar on narrow screens).
   * Override for a back button, or add to it: html`${super.renderToolbarStart()}<a ...>`. */
  protected renderToolbarStart(): unknown {
    return html`<ha-menu-button .hass=${this.hass} .narrow=${this.narrow}></ha-menu-button>`;
  }

  /** At the toolbar's end: the panel's actions (icon buttons, a menu). */
  protected renderActions(): unknown {
    return nothing;
  }

  /** A row under the toolbar (a tab group); nothing by default. */
  protected renderTabs(): unknown {
    return nothing;
  }

  /** With `static fill`, a fixed row at the bottom, above the home bar and the phone's keyboard;
   * nothing by default. */
  protected renderBottom(): unknown {
    return nothing;
  }

  /** The whole toolbar, from the hooks above. */
  protected renderToolbar(): unknown {
    const actions = this.renderActions();
    return html`
      <div class="toolbar">
        ${this.renderToolbarStart()}
        <div class="title">${this.heading()}</div>
        ${empty(actions) ? nothing : html`<div class="actions">${actions}</div>`}
      </div>
    `;
  }

  /** What the panel shows below the toolbar. */
  protected abstract renderContent(): unknown;

  /** Once, when hass is first set: load what the panel shows. Errors are shown. */
  protected firstHass(): void | Promise<void> {}

  /** After the connection drops and comes back (not the first connect): reload what the panel
   * shows, so a transient failure while away does not leave a stale error or empty screen. Defaults
   * to firstHass(); override when the first load does one-time setup that must not run again.
   * A subscribe() there is fine: asking again keeps the one subscription. */
  protected reconnected(): void | Promise<void> {
    return this.firstHass();
  }

  // Reload after a reconnect. The first "ready" fires before a panel mounts (Home Assistant
  // connects, then loads the frontend), so every "ready" this element sees is a reconnect: the
  // socket was lost (the app backgrounded, Home Assistant restarted, the network blipped) and is
  // back. Without this a panel loaded once stays on its last screen — including an error left by a
  // call that failed mid-drop — because firstHass() runs only once.
  private readonly _onReady = (): void => {
    this.error = "";
    void Promise.resolve(this.reconnected()).catch((err: unknown) => this.showError(err));
  };
  private _offReady?: () => void;

  private _watchConnection(): void {
    const connection = this.hass?.connection;
    if (!connection || this._offReady) return;
    connection.addEventListener("ready", this._onReady);
    this._offReady = () => connection.removeEventListener("ready", this._onReady);
  }

  private readonly _subscriptions = new Subscriptions(this);

  /** Live updates: subscribe to `msg` (a @subscription command); `onData` gets each event's
   * data. It stops when the panel leaves the page and starts again when it is back; an error
   * (a refusal) is shown. Asking again for the same message keeps the one subscription. */
  protected subscribe<T>(msg: WsMessage, onData: (data: T) => void): void {
    this._subscriptions.add(msg, onData);
  }

  /** Stop a subscribe() before the panel leaves the page. */
  protected unsubscribe(msg: WsMessage): void {
    this._subscriptions.remove(msg);
  }

  /** The panel's address, such as "/pantry". */
  protected get base(): string {
    return this.route?.prefix || `/${this.panel?.url_path ?? ""}`;
  }

  /** The address within the panel, such as "/shelf/jams?sort=name", encoded. null once the browser is
   * at another page's, which is before Home Assistant removes the panel. */
  protected get address(): string | null {
    const { pathname, search } = window.location;
    return this._within(pathname) ? pathname.slice(this.base.length) + search : null;
  }

  private _within(pathname: string): boolean {
    return pathname === this.base || pathname.startsWith(`${this.base}/`);
  }

  /** Called with each new address: when the panel opens, and after navigate(), a link or the back
   * button. */
  protected addressChanged(_address: string): void {}

  private _addressTold: string | null = null;

  private readonly _tellAddress = (): void => {
    const { address } = this;
    if (address === null || address === this._addressTold) return;
    this._addressTold = address;
    this.addressChanged(address);
  };

  /** Go to an address in the panel; `replace` replaces the current step in the browser's history.
   * Does nothing once the user has left the panel. */
  navigate(path: string, replace = false): void {
    if (!this.isConnected || this.address === null) return;
    const to = new URL(this.base + (/^[/?]|^$/.test(path) ? path : `/${path}`), window.location.origin);
    if (!this._within(to.pathname) || to.href === window.location.href) return;
    const url = to.pathname + to.search + to.hash;
    // as Home Assistant's navigate(), which reads the previous page from the history's state
    const { history, location } = window;
    const { root, from } = (history.state ?? {}) as { root?: boolean; from?: string };
    const kept = { ...(root ? { root } : {}), ...(from === undefined ? {} : { from }) };
    if (replace) history.replaceState(Object.keys(kept).length ? kept : null, "", url);
    else history.pushState({ from: location.pathname + location.search }, "", url);
    window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace } }));
  }

  private _still?: HTMLStyleElement;
  private _around?: ResizeObserver;

  /** Covers the padding Home Assistant puts around a panel for the notch and the home bar. */
  private readonly _fit = (): void => {
    const around = this.parentElement && getComputedStyle(this.parentElement);
    const side = (name: "Top" | "Right" | "Bottom" | "Left"): string =>
      `${-(parseFloat(around?.[`padding${name}`] ?? "") || 0)}px`;
    this.style.margin = `${side("Top")} ${side("Right")} ${side("Bottom")} ${side("Left")}`;
    this.style.setProperty("--_top", `${Math.max(0, this.getBoundingClientRect().top + window.scrollY)}px`);
  };

  connectedCallback(): void {
    super.connectedCallback();
    if ((this.constructor as typeof KitPanel).fill) {
      this.toggleAttribute("fill", true);
      this._fit();
      window.addEventListener("resize", this._fit);
      // rotating the phone changes that padding, sometimes after the resize
      this._around = new ResizeObserver(this._fit);
      if (this.parentElement) this._around.observe(this.parentElement);
      // a rule, not an inline style: there is nothing to restore, whichever panel leaves first
      this._still = document.createElement("style");
      this._still.textContent = "html, body { overscroll-behavior: none !important; }";
      document.head.append(this._still);
    }
    window.addEventListener("location-changed", this._tellAddress);
    window.addEventListener("popstate", this._tellAddress);
    this._tellAddress();
    if (this._started) this._watchConnection(); // re-attached after a disconnect
    this._subscriptions.connected();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this._still?.remove();
    window.removeEventListener("resize", this._fit);
    this._around?.disconnect();
    window.removeEventListener("location-changed", this._tellAddress);
    window.removeEventListener("popstate", this._tellAddress);
    this._offReady?.();
    this._offReady = undefined;
    this._subscriptions.disconnected();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    super.willUpdate(changed);
    if (this.hass && !this._started) {
      this._started = true;
      this._watchConnection();
      Promise.resolve()
        .then(() => this.firstHass())
        .catch((err: unknown) => this.showError(err));
    }
  }

  /** The theme variables the page does not have (an older or newer Home Assistant): the kit's,
   * light or dark as Home Assistant is. */
  private readonly _kitTheme = new ThemeController(this, () => this.hass?.themes);

  /** Keeps the panel's dialogs, sheets and bars above the phone's keyboard. */
  private readonly _keyboard = new KeyboardController(this);

  render() {
    const tabs = this.renderTabs();
    const bottom = this.renderBottom();
    const above = !empty(bottom);
    return html`
      ${this.renderToolbar()}
      ${empty(tabs) ? nothing : html`<div class="tabs">${tabs}</div>`}
      <main class=${above ? "above" : ""}>
        ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        ${this.renderContent()}
      </main>
      ${above ? html`<div class="bottom">${bottom}</div>` : nothing}
    `;
  }

  /** A websocket command's result; rejects with an Error carrying Home Assistant's message. */
  async callWS<T>(msg: WsMessage): Promise<T> {
    if (!this.hass) throw new Error("Home Assistant is not connected yet");
    try {
      return await this.hass.callWS<T>(msg);
    } catch (err) {
      throw new Error(errorText(err));
    }
  }

  /** Shows an error above the content; null clears it. */
  showError(err: unknown): void {
    this.error = err == null ? "" : errorText(err);
  }

  /** A short message at the bottom of the screen, with an optional action such as Undo. */
  showToast(toast: Toast): void {
    showToast(this, { closeLabel: this.hass?.localize?.("ui.common.close"), ...toast });
  }
}
