// Tests of the kit's KitPanel (do not edit, `mise run kit:update` replaces this folder).

import { html } from "lit";
import { afterEach, describe, expect, it } from "vitest";

import { errorText, KitPanel } from "../../src/kit/index.js";
import { fakeHass, mount, settle } from "./fake-hass.js";

class KitTestPanel extends KitPanel {
  static properties = { value: { state: true } };
  declare value?: number;
  loads = 0;

  protected async firstHass() {
    this.loads++;
    this.value = (await this.callWS<{ value: number }>({ type: "kit_test/get" })).value;
  }

  protected renderContent() {
    return html`<span id="value">${this.value ?? "…"}</span>`;
  }

  get lang_() {
    return this.language;
  }

  get tz_() {
    return this.timeZone;
  }
}
customElements.define("kit-test-panel", KitTestPanel);

const panelInfo = { component_name: "custom", url_path: "kit", title: "Kit", icon: null, config: {} };

afterEach(() => document.body.replaceChildren());

describe("KitPanel", () => {
  it("loads once when hass is first set, and renders the toolbar", async () => {
    const hass = fakeHass({ "kit_test/get": () => ({ value: 7 }) });
    const el = await mount<KitTestPanel>("kit-test-panel", { hass, panel: panelInfo, narrow: true });
    await settle(el);
    el.hass = { ...hass }; // every state change sets a new hass
    await settle(el);

    expect(el.loads).toBe(1);
    expect(hass.calls).toEqual([{ type: "kit_test/get" }]);
    const root = el.shadowRoot!;
    expect(root.getElementById("value")!.textContent).toBe("7");
    expect(root.querySelector(".toolbar .title")!.textContent).toBe("Kit");
    expect(root.querySelector("ha-menu-button")).not.toBeNull();
  });

  it("starts when hass is set before the element is attached", async () => {
    const el = document.createElement("kit-test-panel") as KitTestPanel;
    el.hass = fakeHass({ "kit_test/get": () => ({ value: 1 }) });
    document.body.append(el);
    await settle(el);
    expect(el.shadowRoot!.getElementById("value")!.textContent).toBe("1");
  });

  it("shows Home Assistant's error message", async () => {
    const el = await mount<KitTestPanel>("kit-test-panel", { hass: fakeHass() });
    await settle(el);
    expect(el.shadowRoot!.querySelector(".error")!.textContent).toBe("Unknown command kit_test/get");
    el.showError(null);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector(".error")).toBeNull();
  });

  it("knows the user's language and time zone", async () => {
    const hass = fakeHass({ "kit_test/get": () => ({ value: 1 }) }, {
      config: { time_zone: "Europe/Ljubljana" },
      locale: { language: "sl", time_zone: "server" },
    });
    const el = await mount<KitTestPanel>("kit-test-panel", { hass });
    expect([el.lang_, el.tz_]).toEqual(["sl", "Europe/Ljubljana"]);
  });

  it("errorText reads errors, HA's { code, message } and anything else", () => {
    expect(errorText(new Error("a"))).toBe("a");
    expect(errorText({ code: "not_found", message: "b" })).toBe("b");
    expect(errorText({ code: "not_found" })).toBe("not_found");
    expect(errorText("c")).toBe("c");
  });
});
