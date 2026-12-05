// Tests of the kit's theme variables (from ha-integration-kit; do not edit, `mise run kit:update`
// replaces frontend/test/kit/): a panel gets the variables the page does not have, and only those.
import { afterEach, describe, expect, it } from "vitest";

import { fillTheme, HA_THEME_DARK, HA_THEME_LIGHT } from "../../src/kit/ha-theme.js";

afterEach(() => {
  document.body.replaceChildren();
});

const someDark = Object.keys(HA_THEME_DARK).find((k) => k.startsWith("--wa-color"))!;

describe("fillTheme", () => {
  it("sets what the page does not have, light or dark", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const set = fillTheme(host, false);
    expect(set.size).toBe(Object.keys(HA_THEME_LIGHT).length);
    expect(host.style.getPropertyValue(someDark)).toBe(HA_THEME_LIGHT[someDark] ?? "");
    fillTheme(host, true, set);
    expect(host.style.getPropertyValue(someDark)).toBe(HA_THEME_DARK[someDark]);
  });

  it("leaves what the page has: Home Assistant's own values and the user's theme", () => {
    // the page: Home Assistant's element the panel is in, with a value of its own
    const page = document.body.appendChild(document.createElement("div"));
    page.style.setProperty("--ha-color-primary-50", "rebeccapurple");
    const host = page.appendChild(document.createElement("div"));
    const set = fillTheme(host, false);
    expect(set.has("--ha-color-primary-50")).toBe(false);
    expect(host.style.getPropertyValue("--ha-color-primary-50")).toBe("");
  });
});
