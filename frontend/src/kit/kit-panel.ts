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
// sidebar on narrow screens), calls firstHass() once when hass is first set, and shows errors.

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
import { fillTheme } from "./ha-theme.js";
import type { HomeAssistant, PanelInfo, WsMessage } from "./types.js";

/** An error's text: Home Assistant rejects callWS with { code, message }. */
export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const { message, code } = err as { message?: unknown; code?: unknown };
    if (message) return String(message);
    if (code) return String(code);
  }
  return String(err);
}

export abstract class KitPanel extends LitElement {
  // Typed as PropertyDeclarations so subclasses can declare their own (Lit merges them).
  static properties: PropertyDeclarations = {
    hass: { attribute: false },
    narrow: { type: Boolean },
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
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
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

  /** The toolbar's title: the panel's sidebar title by default. */
  protected heading(): string {
    return this.panel?.title ?? "";
  }

  /** What the panel shows below the toolbar. */
  protected abstract renderContent(): unknown;

  /** Once, when hass is first set: load what the panel shows. Errors are shown. */
  protected firstHass(): void | Promise<void> {}

  protected willUpdate(changed: PropertyValues<this>): void {
    super.willUpdate(changed);
    if (this.hass && !this._started) {
      this._started = true;
      Promise.resolve()
        .then(() => this.firstHass())
        .catch((err: unknown) => this.showError(err));
    }
    // The theme variables the page does not have (an older or newer Home Assistant): the kit's,
    // light or dark as Home Assistant is.
    const dark = Boolean(this.hass?.themes?.darkMode);
    if (this._themeVars === undefined || dark !== this._themeDark) {
      this._themeDark = dark;
      this._themeVars = fillTheme(this, dark, this._themeVars);
    }
  }

  private _themeVars?: Set<string>;
  private _themeDark = false;

  render() {
    return html`
      <div class="toolbar">
        <ha-menu-button></ha-menu-button>
        <div class="title">${this.heading()}</div>
      </div>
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
}
