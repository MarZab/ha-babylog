// Tests of the kit's KitPanel (do not edit, `mise run kit:update` replaces this folder).

import { css, html } from "lit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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

  shown: string[] = [];

  protected addressChanged(address: string) {
    this.shown.push(address);
  }

  get address_() {
    return this.address;
  }

  get lang_() {
    return this.language;
  }

  get tz_() {
    return this.timeZone;
  }
}
customElements.define("kit-test-panel", KitTestPanel);

class KitLivePanel extends KitTestPanel {
  protected async firstHass() {
    await super.firstHass();
    this.subscribe<{ value: number }>({ type: "kit_test/subscribe" }, (data) => {
      this.value = data.value;
    });
  }
}
customElements.define("kit-live-panel", KitLivePanel);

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

class KitReconnectPanel extends KitTestPanel {
  reconnects = 0;

  protected async reconnected() {
    this.reconnects++; // one-time setup stays done: only refresh
  }
}
customElements.define("kit-reconnect-panel", KitReconnectPanel);

class KitLayoutPanel extends KitPanel {
  protected renderContent() {
    return html`<span id="value">content</span>`;
  }

  render() {
    return html`<section id="layout">${this.renderContent()}</section>`;
  }
}
customElements.define("kit-layout-panel", KitLayoutPanel);

class KitFillPanel extends KitLayoutPanel {
  static fill = true;
  static styles = css`:host { color: red; }`; // none of KitPanel's
}
customElements.define("kit-fill-panel", KitFillPanel);

class KitBottomPanel extends KitPanel {
  static fill = true;

  protected renderContent() {
    return html`content`;
  }

  protected renderBottom() {
    return html`<button>Add</button>`;
  }
}
customElements.define("kit-bottom-panel", KitBottomPanel);

const panelInfo = { component_name: "custom", url_path: "kit", title: "Kit", icon: null, config: {} };

afterEach(() => document.body.replaceChildren());

describe("KitPanel", () => {
  it("loads once when hass is first set, and renders the toolbar with no actions or tabs", async () => {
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
    const menu = root.querySelector("ha-menu-button") as HTMLElement & {
      hass?: unknown;
      narrow?: boolean;
    };
    expect(menu.hass).toBe(el.hass);
    expect(menu.narrow).toBe(true);
    expect(el.hasAttribute("narrow")).toBe(true); // for styles
    expect(root.querySelector(".toolbar .actions")).toBeNull();
    expect(root.querySelector(".tabs")).toBeNull();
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

  it("keeps one live subscription while it is on the page", async () => {
    const hass = fakeHass({ "kit_test/get": () => ({ value: 1 }) });
    const el = await mount<KitLivePanel>("kit-live-panel", { hass });
    await settle(el);
    expect(hass.subscribed).toEqual([{ type: "kit_test/subscribe" }]);
    hass.push("kit_test/subscribe", { value: 7 });
    expect(el.value).toBe(7);

    hass.emit("ready"); // reconnected() runs firstHass() again: still one subscription
    await settle(el);
    expect(hass.subscribed).toEqual([{ type: "kit_test/subscribe" }]);

    el.remove(); // off the page: stopped
    await settle(el);
    expect(hass.subscribed).toEqual([]);
    document.body.append(el); // and back: running again
    await settle(el);
    expect(hass.subscribed).toEqual([{ type: "kit_test/subscribe" }]);
    hass.push("kit_test/subscribe", { value: 8 });
    expect(el.value).toBe(8);
  });

  it("shows a refused subscription as an error", async () => {
    const hass = fakeHass({
      "kit_test/get": () => ({ value: 1 }),
      "kit_test/subscribe": () => {
        throw { code: "home_assistant_error", message: "You are not allowed to do this" };
      },
    });
    const el = await mount<KitLivePanel>("kit-live-panel", { hass });
    await settle(el);
    expect(hass.subscribed).toEqual([]);
    expect(el.shadowRoot!.querySelector(".error")!.textContent).toContain("not allowed");
  });

  it("knows the user's language and time zone", async () => {
    const hass = fakeHass({ "kit_test/get": () => ({ value: 1 }) }, {
      config: { time_zone: "Europe/Ljubljana" },
      locale: { language: "sl", time_zone: "server" },
    });
    const el = await mount<KitTestPanel>("kit-test-panel", { hass });
    expect([el.lang_, el.tz_]).toEqual(["sl", "Europe/Ljubljana"]);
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

  it("calls an overridden reconnected() on reconnect instead of firstHass() again", async () => {
    const hass = fakeHass({ "kit_test/get": () => ({ value: 1 }) });
    const el = await mount<KitReconnectPanel>("kit-reconnect-panel", { hass });
    await settle(el);
    expect([el.loads, el.reconnects]).toEqual([1, 0]);

    hass.emit("ready");
    await settle(el);
    expect([el.loads, el.reconnects]).toEqual([1, 1]);
    expect(hass.calls).toEqual([{ type: "kit_test/get" }]);
  });

  it("draws a render() of its own instead of the toolbar and main", async () => {
    const el = await mount<KitLayoutPanel>("kit-layout-panel", { hass: fakeHass(), panel: panelInfo });
    const root = el.shadowRoot!;
    expect(root.querySelector("#layout > #value")!.textContent).toBe("content");
    expect(root.querySelector(".toolbar")).toBeNull();
    expect(root.querySelector("main")).toBeNull();
  });

  describe("its address", () => {
    const route = { prefix: "/kit", path: "" };
    const moves: unknown[] = [];
    const moved = (ev: Event) => moves.push((ev as CustomEvent).detail);
    const where = () => window.location.pathname + window.location.search;

    beforeEach(() => {
      moves.length = 0;
      window.addEventListener("location-changed", moved);
      window.history.replaceState(null, "", "/kit");
    });
    afterEach(() => {
      window.removeEventListener("location-changed", moved);
      window.history.replaceState(null, "", "/");
    });

    it("changes as a new step or in place, and tells Home Assistant", async () => {
      const el = await mount<KitTestPanel>("kit-test-panel", { hass: fakeHass(), route });
      expect(el.address_).toBe("");
      const steps = window.history.length;
      el.navigate("/shelf/jams?sort=name");
      expect([where(), el.address_]).toEqual(["/kit/shelf/jams?sort=name", "/shelf/jams?sort=name"]);
      expect(window.history.length).toBe(steps + 1);
      expect(window.history.state).toEqual({ from: "/kit" }); // as Home Assistant's own pages

      el.navigate("shelf/spices", true);
      expect(where()).toBe("/kit/shelf/spices");
      expect(window.history.length).toBe(steps + 1);
      expect(window.history.state).toEqual({ from: "/kit" });
      el.navigate("/shelf/spices"); // there already
      expect(moves).toEqual([{ replace: false }, { replace: true }]);

      el.navigate("");
      expect(where()).toBe("/kit");
    });

    it("hears of each address once, also when only the query changes", async () => {
      window.history.replaceState(null, "", "/kit/day");
      const el = await mount<KitTestPanel>("kit-test-panel", { hass: fakeHass(), route });
      expect(el.shown).toEqual(["/day"]); // where it is opened
      el.navigate("/day?sort=name");
      window.history.replaceState(null, "", "/kit/week"); // as the browser's back button
      window.dispatchEvent(new PopStateEvent("popstate"));
      window.dispatchEvent(new CustomEvent("location-changed")); // the same one
      window.history.replaceState(null, "", "/energy");
      window.dispatchEvent(new CustomEvent("location-changed")); // leaving
      expect(el.shown).toEqual(["/day", "/day?sort=name", "/week"]);
      el.remove();
      window.history.replaceState(null, "", "/kit");
      window.dispatchEvent(new CustomEvent("location-changed"));
      expect(el.shown).toHaveLength(3);
    });

    it("goes to a name that needs encoding once, and never out of the panel", async () => {
      const el = await mount<KitTestPanel>("kit-test-panel", { hass: fakeHass(), route });
      const steps = window.history.length;
      el.navigate("/shelf/češnje in slive");
      el.navigate("/shelf/češnje in slive");
      expect(window.history.length).toBe(steps + 1);
      expect(decodeURIComponent(el.address_!)).toBe("/shelf/češnje in slive");
      el.navigate("/../energy");
      expect(moves).toHaveLength(1);
    });

    it("knows its address without a route", async () => {
      const el = await mount<KitTestPanel>("kit-test-panel", { hass: fakeHass(), panel: panelInfo });
      el.navigate("day");
      expect(where()).toBe("/kit/day");
    });

    it.each(["/energy", "/kitchen", "/kit-other/day"])("leaves another page's alone: %s", async (page) => {
      const el = await mount<KitTestPanel>("kit-test-panel", { hass: fakeHass(), route });
      window.history.replaceState(null, "", page);
      el.navigate("/day");
      el.navigate("/day", true);
      expect([where(), el.address_, moves]).toEqual([page, null, []]);
    });

    it("stays as it is once the panel is gone", async () => {
      const el = await mount<KitTestPanel>("kit-test-panel", { hass: fakeHass(), route });
      el.remove();
      el.navigate("/day");
      expect([where(), moves]).toEqual(["/kit", []]);
    });
  });

  it("fills the screen over the space Home Assistant leaves for the notch, when it asks for it", async () => {
    document.body.innerHTML = `<div style="padding: 47px 1px 34px 2px"></div>`;
    const around = document.body.firstElementChild as HTMLElement;
    const el = document.createElement("kit-fill-panel");
    around.append(el);
    expect(el.hasAttribute("fill")).toBe(true);
    expect(getComputedStyle(el).display).toBe("flex");
    expect(el.style.margin).toBe("-47px -1px -34px -2px");
    around.style.padding = "0px 47px 21px 47px"; // the phone was turned
    window.dispatchEvent(new Event("resize"));
    expect(el.style.margin).toBe("0px -47px -21px");

    const plain = document.createElement("kit-layout-panel");
    around.append(plain);
    expect(plain.hasAttribute("fill")).toBe(false);
    expect(plain.style.margin).toBe("");
  });

  it("has a row at the bottom, when it gives one", async () => {
    const plain = await mount("kit-layout-panel", { hass: fakeHass() });
    expect(plain.shadowRoot!.querySelector(".bottom")).toBeNull();
    const el = await mount("kit-bottom-panel", { hass: fakeHass() });
    expect(el.shadowRoot!.querySelector("main.above + .bottom")!.textContent).toBe("Add");
  });

  it("keeps the page still while it is shown, when it fills the screen", async () => {
    const page = () => getComputedStyle(document.documentElement).overscrollBehavior;
    const before = page();
    const plain = await mount("kit-layout-panel", { hass: fakeHass() });
    expect(page()).toBe(before);
    plain.remove();

    const el = await mount("kit-fill-panel", { hass: fakeHass() });
    expect(page()).toBe("none");
    const next = await mount("kit-fill-panel", { hass: fakeHass() }); // shown before the other goes
    el.remove();
    expect(page()).toBe("none");
    next.remove();
    expect(page()).toBe(before);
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
