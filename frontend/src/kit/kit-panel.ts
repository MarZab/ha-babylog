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
//
// The toolbar, left to right: renderToolbarStart() (the menu button; override it for a back
// button, or add after super.renderToolbarStart()), heading() (text or a template), then
// renderActions() (icon buttons, a menu). renderTabs() is a row under it (a tab group).
// Override render() only for a layout of its own; renderToolbar() is the whole toolbar.

import {
  css,
  type CSSResultGroup,
  html,
  LitElement,
  nothing,
  type PropertyDeclarations,
  type PropertyValues,
} from "lit";

import { language, type Loc, loc, timeZone } from "./dates.js";
import { errorText } from "./errors.js";
import { Subscriptions } from "./subscriptions.js";
import { ThemeController } from "./theme-controller.js";
import { showToast, type Toast } from "./toast.js";
import type { HomeAssistant, PanelInfo, WsMessage } from "./types.js";

/** Nothing to draw: a hook left as it is. */
const empty = (part: unknown): boolean => part === nothing || part == null || part === "";

export { errorText } from "./errors.js";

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

  private _started = false;

  constructor() {
    super();
    this.narrow = false;
    this.error = "";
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
    .toolbar {
      display: flex;
      align-items: center;
      height: var(--header-height, 56px);
      padding: 0 12px;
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
    }
    main {
      padding: 16px 24px;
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

  connectedCallback(): void {
    super.connectedCallback();
    if (this._started) this._watchConnection(); // re-attached after a disconnect
    this._subscriptions.connected();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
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

  render() {
    const tabs = this.renderTabs();
    return html`
      ${this.renderToolbar()}
      ${empty(tabs) ? nothing : html`<div class="tabs">${tabs}</div>`}
      <main>
        ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        ${this.renderContent()}
      </main>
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
