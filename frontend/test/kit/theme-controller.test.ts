// Tests of the kit's ThemeController (from ha-integration-kit; do not edit, `mise run kit:update`
// replaces frontend/test/kit/): the variables the page lacks, read once per page, set again when
// dark mode changes.
import { LitElement } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HA_THEME_DARK, HA_THEME_LIGHT } from "../../src/kit/ha-theme.js";
import type { HomeAssistant } from "../../src/kit/index.js";
import { forgetTheme, ThemeController } from "../../src/kit/index.js";

class KitThemeCard extends LitElement {
  static properties = { hass: { attribute: false } };
  declare hass?: Partial<HomeAssistant>;
  readonly theme = new ThemeController(this, () => this.hass?.themes);
}
customElements.define("kit-theme-card", KitThemeCard);

// a variable with a light value and a different dark one, so each comparison means something
const someDark = Object.keys(HA_THEME_DARK).find(
  (k) => k.startsWith("--wa-color") && HA_THEME_LIGHT[k] && HA_THEME_LIGHT[k] !== HA_THEME_DARK[k],
)!;

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute("style");
  forgetTheme();
  vi.restoreAllMocks();
});

async function card(parent: HTMLElement, dark = false): Promise<KitThemeCard> {
  const el = document.createElement("kit-theme-card") as KitThemeCard;
  el.hass = { themes: { darkMode: dark } };
  parent.append(el);
  await el.updateComplete;
  return el;
}

describe("ThemeController", () => {
  it("sets what the page lacks, and leaves what it has", async () => {
    expect(HA_THEME_LIGHT[someDark]).toBeTruthy();
    document.documentElement.style.setProperty("--ha-color-primary-50", "rebeccapurple");
    const el = await card(document.body.appendChild(document.createElement("div")));
    expect(el.style.getPropertyValue("--ha-color-primary-50")).toBe("");
    expect(el.style.getPropertyValue(someDark)).toBe(HA_THEME_LIGHT[someDark]);
  });

  it("reads what the page lacks from the page, not from the first card's parent", async () => {
    // the first card's parent has a variable the page lacks; the next card's does not
    const name = "--ha-color-primary-50";
    const first = document.body.appendChild(document.createElement("div"));
    first.style.setProperty(name, "rebeccapurple");
    await card(first);
    const el = await card(document.body.appendChild(document.createElement("div")));
    expect(el.style.getPropertyValue(name)).toBe(HA_THEME_LIGHT[name]);
  });

  it("replaces a value no browser can use (Home Assistant 2026.12's dark mode)", async () => {
    const page = document.body.appendChild(document.createElement("div"));
    const name = "--wa-form-control-padding-inline";
    document.documentElement.style.setProperty(name, "var(--ha-space-3)@layer wa-utilities{@supports (x) {}}");
    const el = await card(page, true);
    expect(el.style.getPropertyValue(name)).toBe(HA_THEME_DARK[name] ?? HA_THEME_LIGHT[name]);
    expect(el.style.getPropertyValue(name)).not.toBe("");
  });

  it("reads the page once for many cards", async () => {
    const page = document.body.appendChild(document.createElement("div"));
    const read = vi.spyOn(window, "getComputedStyle");
    const cards = [];
    for (let i = 0; i < 5; i++) cards.push(await card(page));
    expect(read).toHaveBeenCalledTimes(1);
    expect(cards[4].style.getPropertyValue(someDark)).toBe(cards[0].style.getPropertyValue(someDark));
  });

  it("follows dark mode", async () => {
    const el = await card(document.body.appendChild(document.createElement("div")));
    el.hass = { themes: { darkMode: true } };
    await el.updateComplete;
    expect(el.style.getPropertyValue(someDark)).toBe(HA_THEME_DARK[someDark]);
    el.hass = { themes: { darkMode: false } };
    await el.updateComplete;
    expect(el.style.getPropertyValue(someDark)).toBe(HA_THEME_LIGHT[someDark]);
  });
});
