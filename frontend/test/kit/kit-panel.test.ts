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

class KitHooksPanel extends KitPanel {
  protected heading() {
    return html`<b id="heading">Mine</b>`;
  }

  protected renderToolbarStart() {
    return html`<a id="back" href="/kit">Back</a>`;
  }

  protected renderActions() {
    return html`<button id="refresh">Refresh</button>`;
  }

  protected renderTabs() {
    return html`<nav id="tabs">Day</nav>`;
  }

  protected renderContent() {
    return html`<span id="value">content</span>`;
  }
}
customElements.define("kit-hooks-panel", KitHooksPanel);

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

  it("reloads and clears a stale error when the connection comes back", async () => {
    let value = 1;
    const hass = fakeHass({ "kit_test/get": () => ({ value: value++ }) });
    const el = await mount<KitTestPanel>("kit-test-panel", { hass });
    await settle(el);
    expect(el.loads).toBe(1);
    el.showError("gone while away"); // an error left by a call that failed during the drop
    await el.updateComplete;

    hass.emit("ready"); // the connection is back
    await settle(el);
    expect(el.loads).toBe(2); // reloaded
    expect(el.shadowRoot!.querySelector(".error")).toBeNull(); // the stale error is cleared
    expect(el.shadowRoot!.getElementById("value")!.textContent).toBe("2");
  });

  it("knows the user's language and time zone", async () => {
    const hass = fakeHass({ "kit_test/get": () => ({ value: 1 }) }, {
      config: { time_zone: "Europe/Ljubljana" },
      locale: { language: "sl", time_zone: "server" },
    });
    const el = await mount<KitTestPanel>("kit-test-panel", { hass });
    expect([el.lang_, el.tz_]).toEqual(["sl", "Europe/Ljubljana"]);
  });

  it("hands the menu button hass and narrow; no actions or tabs by default", async () => {
    const hass = fakeHass({ "kit_test/get": () => ({ value: 1 }) });
    const el = await mount<KitTestPanel>("kit-test-panel", { hass, panel: panelInfo, narrow: true });
    const menu = el.shadowRoot!.querySelector("ha-menu-button") as HTMLElement & {
      hass?: unknown;
      narrow?: boolean;
    };
    expect(menu.hass).toBe(hass);
    expect(menu.narrow).toBe(true);
    expect(el.shadowRoot!.querySelector(".toolbar .actions")).toBeNull();
    expect(el.shadowRoot!.querySelector(".tabs")).toBeNull();
  });

  it("draws the toolbar from its hooks: start, a heading template, actions and tabs", async () => {
    const el = await mount<KitHooksPanel>("kit-hooks-panel", { hass: fakeHass(), panel: panelInfo });
    const root = el.shadowRoot!;
    const toolbar = root.querySelector(".toolbar")!;
    expect(toolbar.querySelector("ha-menu-button")).toBeNull(); // the back link instead
    expect(toolbar.firstElementChild!.id).toBe("back");
    expect(toolbar.querySelector(".title #heading")!.textContent).toBe("Mine");
    expect(toolbar.lastElementChild!.matches(".actions")).toBe(true);
    expect(toolbar.querySelector(".actions #refresh")).not.toBeNull();
    expect(root.querySelector(".toolbar + .tabs #tabs")).not.toBeNull();
    expect(root.querySelector("main #value")!.textContent).toBe("content");
  });

  it("fills the theme variables the page lacks", async () => {
    const el = await mount<KitTestPanel>("kit-test-panel", { hass: fakeHass() });
    expect(el.style.getPropertyValue("--ha-color-primary-50")).not.toBe("");
  });

  it("errorText reads errors, HA's { code, message } and anything else", () => {
    expect(errorText(new Error("a"))).toBe("a");
    expect(errorText({ code: "not_found", message: "b" })).toBe("b");
    expect(errorText({ code: "not_found" })).toBe("not_found");
    expect(errorText("c")).toBe("c");
    expect(errorText({})).toBe("Unknown error"); // never the useless "[object Object]"
    expect(errorText(null)).toBe("Unknown error");
  });
});
