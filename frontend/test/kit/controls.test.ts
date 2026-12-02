// Tests of the kit's form controls (do not edit, `mise run kit:update` replaces this
// folder).

import { LitElement } from "lit";
import { afterEach, describe, expect, it } from "vitest";

import { type KitButton, type KitSelect } from "../../src/kit/index.js";
import { mount } from "./fake-hass.js";

afterEach(() => document.body.replaceChildren());

const OPTIONS = [
  { value: "read", label: "Read" },
  { value: "edit", label: "Manage" },
];

describe("kit-select", () => {
  it("is a native select outside Home Assistant", async () => {
    const el = await mount<KitSelect>("kit-select", { label: "Level", value: "edit", options: OPTIONS });
    expect(el.native).toBe(true);
    const native = el.shadowRoot!.querySelector("select")!;
    expect(native.value).toBe("edit");
    expect(native.getAttribute("aria-label")).toBe("Level");

    const picked: string[] = [];
    el.addEventListener("change", (e) => picked.push((e as CustomEvent<{ value: string }>).detail.value));
    native.value = "read";
    native.dispatchEvent(new Event("change"));
    expect(picked).toEqual(["read"]);
    expect(el.value).toBe("read");
  });
});

describe("kit-button", () => {
  it("is a native button and keeps clicks from its owner while disabled", async () => {
    const el = await mount<KitButton>("kit-button", { variant: "primary", disabled: true });
    expect(el.shadowRoot!.querySelector("button")!.className).toBe("primary");
    let clicks = 0;
    el.addEventListener("click", () => clicks++);
    el.click();
    el.disabled = false;
    await el.updateComplete;
    el.click();
    expect(clicks).toBe(1);
  });
});

// Last: once defined, an element stays defined for the rest of this file.
describe("with Home Assistant's elements", () => {
  it("draws ha-select and ha-button and passes their choice on", async () => {
    class FakeHaSelect extends LitElement {
      static properties = { value: {}, options: {}, label: {}, disabled: {} };
    }
    class FakeHaButton extends LitElement {
      static properties = { variant: {}, appearance: {}, disabled: {} };
    }
    customElements.define("ha-select", FakeHaSelect);
    customElements.define("ha-button", FakeHaButton);

    const select = await mount<KitSelect>("kit-select", { label: "Level", value: "read", options: OPTIONS });
    expect(select.native).toBe(false);
    const ha = select.shadowRoot!.querySelector("ha-select") as unknown as Record<string, unknown> & Element;
    expect(ha.options).toEqual(OPTIONS);
    expect(ha.value).toBe("read");
    expect(ha.label).toBe("Level");
    const picked: string[] = [];
    select.addEventListener("change", (e) => picked.push((e as CustomEvent<{ value: string }>).detail.value));
    ha.dispatchEvent(new CustomEvent("selected", { detail: { value: "edit" } }));
    expect(picked).toEqual(["edit"]);

    const button = await mount<KitButton>("kit-button", { variant: "danger" });
    const haButton = button.shadowRoot!.querySelector("ha-button")!;
    expect(haButton.getAttribute("variant")).toBe("danger");
    expect(haButton.getAttribute("appearance")).toBe("plain");
  });
});
