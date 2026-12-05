// Home Assistant's theme variables for any of the integration's elements (from
// ha-integration-kit; do not edit, `mise run kit:update` replaces frontend/src/kit/).
//
//   class MyCard extends LitElement {
//     private theme = new ThemeController(this, () => this.hass?.themes);
//   }
//
// Sets on the element the variables of ha-theme.ts the page does not have (an older or newer
// Home Assistant), light or dark as Home Assistant is, like fillTheme(). What the page lacks is
// looked up once per document, theme and light/dark, not once per element: many cards on one
// dashboard read the page's ~1,000 variables once, on the document's root element (where Home
// Assistant puts its theme), whatever element the first card is in. A change of dark mode or
// theme (hass.themes) sets them again. KitPanel uses one.

import type { ReactiveController, ReactiveControllerHost } from "lit";

import { HA_THEME_DARK, HA_THEME_LIGHT, pageHas } from "./ha-theme.js";
import type { HomeAssistant } from "./types.js";

type Themes = HomeAssistant["themes"];
type Values = readonly (readonly [string, string])[];

/** By document, then by theme and light/dark: the variables the page lacks, with their values. */
let lacking = new WeakMap<Document, Map<string, Values>>();

/** The theme variables the page lacks for `host`, read once per document and `key`. */
export function lackingTheme(host: HTMLElement, dark: boolean, key: string): Values {
  const doc = host.ownerDocument;
  let byKey = lacking.get(doc);
  if (!byKey) lacking.set(doc, (byKey = new Map()));
  let found = byKey.get(key);
  if (!found) {
    const page = getComputedStyle(doc.documentElement);
    const values = dark ? { ...HA_THEME_LIGHT, ...HA_THEME_DARK } : HA_THEME_LIGHT;
    found = Object.entries(values).filter(([name]) => !pageHas(page, name));
    byKey.set(key, found);
  }
  return found;
}

/** Forgets what the pages lack (tests, or a page whose theme changed without hass.themes). */
export function forgetTheme(): void {
  lacking = new WeakMap();
}

export class ThemeController implements ReactiveController {
  private readonly host: ReactiveControllerHost & HTMLElement;
  private readonly themes: () => Themes;
  private key?: string;
  private set: readonly string[] = [];

  /** `themes`: Home Assistant's hass.themes (darkMode, theme), read before every render. */
  constructor(host: ReactiveControllerHost & HTMLElement, themes: () => Themes) {
    this.host = host;
    this.themes = themes;
    host.addController(this);
  }

  hostConnected(): void {
    this.key = undefined; // perhaps another page: look again
    this.apply();
  }

  hostUpdate(): void {
    this.apply();
  }

  /** Whether the variables are dark ones. */
  get dark(): boolean {
    return Boolean(this.themes()?.darkMode);
  }

  private apply(): void {
    if (!this.host.isConnected) return;
    const themes = this.themes();
    const dark = Boolean(themes?.darkMode);
    const key = `${dark ? "dark" : "light"} ${String(themes?.theme ?? "")}`;
    if (key === this.key) return;
    this.key = key;
    const style = this.host.style;
    for (const name of this.set) style.removeProperty(name);
    const values = lackingTheme(this.host, dark, key);
    for (const [name, value] of values) style.setProperty(name, value);
    this.set = values.map(([name]) => name);
  }
}
