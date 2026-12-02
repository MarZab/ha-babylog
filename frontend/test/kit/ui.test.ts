// Tests of the kit's typed element functions and the elements behind them (do not edit,
// `mise run kit:update` replaces this folder). Outside Home Assistant they draw native elements.

import { html, LitElement, render } from "lit";
import { afterEach, describe, expect, it } from "vitest";

import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  Icon,
  IconButton,
  Input,
  type KitAlert,
  type KitDialog,
  type KitIconButton,
  type KitInput,
  type KitSwitch,
  Select,
  Switch,
  KIT_PREFIX,
  tagName,
  Textarea,
} from "../../src/kit/index.js";

afterEach(() => document.body.replaceChildren());

/** Renders a template into a new box on the page and waits for the kit element in it. */
async function draw<T extends LitElement>(template: unknown, tag: string): Promise<T> {
  const box = document.body.appendChild(document.createElement("div"));
  render(template, box);
  const el = box.querySelector(tag) as T;
  await el.updateComplete;
  return el;
}

const PATH = "M12 2L2 22h20z";

describe("Button and IconButton", () => {
  it("call onClick, and not while disabled", async () => {
    let clicks = 0;
    const el = await draw<LitElement>(Button({ variant: "primary", onClick: () => clicks++ }, "Save"), "kit-button");
    el.click();
    expect(clicks).toBe(1);
    expect(el.textContent).toBe("Save");

    const icon = await draw<KitIconButton>(
      IconButton({ path: PATH, label: "Next", disabled: true, onClick: () => clicks++ }),
      "kit-icon-button",
    );
    icon.click();
    expect(clicks).toBe(1);
    const button = icon.shadowRoot!.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("Next");
    expect(button.querySelector("path")!.getAttribute("d")).toBe(PATH);
  });
});

describe("attributes the functions pass on", () => {
  it("IconButton: a toggle's state and what it opens", async () => {
    const toggle = await draw<LitElement>(
      IconButton({ path: "M0 0h24v24H0z", label: "Menu", pressed: true, popup: "menu" }),
      "kit-icon-button",
    );
    const button = toggle.shadowRoot!.querySelector("button")!;
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    const plain = await draw<LitElement>(IconButton({ path: "M0 0", label: "Close" }), "kit-icon-button");
    expect(plain.shadowRoot!.querySelector("button")!.hasAttribute("aria-pressed")).toBe(false);
  });

  it("Input: limits, autofill, spelling and the outlined look", async () => {
    const el = await draw<KitInput>(
      Input({
        value: "2",
        type: "number",
        min: 1,
        max: 99,
        step: 1,
        autocomplete: "off",
        spellcheck: false,
        appearance: "outlined",
      }),
      "kit-input",
    );
    const input = el.shadowRoot!.querySelector("input")!;
    expect([input.min, input.max, input.step]).toEqual(["1", "99", "1"]);
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.getAttribute("spellcheck")).toBe("false");
    expect(el.getAttribute("appearance")).toBe("outlined");
  });
});

describe("Input and Textarea", () => {
  it("pass the value to onInput and onChange", async () => {
    const seen: string[] = [];
    const el = await draw<KitInput>(
      Input({
        label: "Name",
        value: "jam",
        type: "search",
        onInput: (v) => seen.push(`input ${v}`),
        onChange: (v) => seen.push(`change ${v}`),
      }),
      "kit-input",
    );
    const input = el.shadowRoot!.querySelector("input")!;
    expect(input.value).toBe("jam");
    expect(input.type).toBe("search");
    input.value = "jams";
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(seen).toEqual(["input jams", "change jams"]);
    expect(el.value).toBe("jams");

    const area = await draw<LitElement>(Textarea({ value: "a\nb", rows: 5 }), "kit-textarea");
    expect(area.shadowRoot!.querySelector("textarea")!.getAttribute("rows")).toBe("5");
  });
});

describe("Switch and Checkbox", () => {
  it("pass checked to onChange", async () => {
    const seen: boolean[] = [];
    const el = await draw<KitSwitch>(Switch({ checked: false, onChange: (on) => seen.push(on) }, "Shown"), "kit-switch");
    const box = el.shadowRoot!.querySelector("input")!;
    expect(box.getAttribute("role")).toBe("switch");
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect(seen).toEqual([true]);
    expect(el.checked).toBe(true);

    const check = await draw<LitElement>(Checkbox({ checked: true }, "Done"), "kit-checkbox");
    expect(check.shadowRoot!.querySelector("input")!.checked).toBe(true);
  });
});

describe("Select", () => {
  it("passes the picked value to onChange", async () => {
    const seen: string[] = [];
    const el = await draw<LitElement>(
      Select({
        value: "a",
        options: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ],
        onChange: (v) => seen.push(v),
      }),
      "kit-select",
    );
    const select = el.shadowRoot!.querySelector("select")!;
    select.value = "b";
    select.dispatchEvent(new Event("change"));
    expect(seen).toEqual(["b"]);
  });
});

describe("Alert, Dialog and Icon", () => {
  it("draw their content and report dismiss and close", async () => {
    let dismissed = 0;
    const alert = await draw<KitAlert>(
      Alert({ type: "error", title: "Failed", onDismiss: () => dismissed++ }, "No disk space"),
      "kit-alert",
    );
    expect(alert.shadowRoot!.querySelector(".native.error .title")!.textContent).toBe("Failed");
    alert.shadowRoot!.querySelector("button")!.click();
    expect(dismissed).toBe(1);

    let closed = 0;
    const dialog = await draw<KitDialog>(
      Dialog({ open: true, title: "Move", onClose: () => closed++, footer: html`<b>OK</b>` }, "Where to?"),
      "kit-dialog",
    );
    expect(dialog.shadowRoot!.querySelector("h2")!.textContent).toBe("Move");
    expect(dialog.querySelector('[slot="footer"]')!.textContent).toBe("OK");
    dialog.shadowRoot!.querySelector("dialog")!.dispatchEvent(new Event("close"));
    expect(closed).toBe(1);
    expect(dialog.open).toBe(false);

    const icon = await draw<LitElement>(Icon({ path: PATH }), "kit-icon");
    expect(icon.shadowRoot!.querySelector("path")!.getAttribute("d")).toBe(PATH);
  });
});

describe("element names", () => {
  it("are kit-* in tests (pantry-kit-* in pantry's build)", () => {
    expect(KIT_PREFIX).toBe("kit");
    expect(tagName("button")).toBe("kit-button");
  });

  it("give every element its kit-<name> class, the same in every integration", async () => {
    const input = await draw<KitInput>(Input({ class: "tag", value: "" }), "kit-input");
    expect([...input.classList]).toEqual(["kit-input", "tag"]);
  });
});

describe("in Home Assistant", () => {
  it("draws Home Assistant's element once the page defines it", async () => {
    const el = await draw<KitIconButton>(IconButton({ path: PATH, label: "Next" }), "kit-icon-button");
    expect(el.native).toBe(true);
    customElements.define("ha-icon-button", class extends HTMLElement {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
    const ha = el.shadowRoot!.querySelector("ha-icon-button") as HTMLElement & { path: string; label: string };
    expect(ha.path).toBe(PATH);
    expect(ha.label).toBe("Next");
  });

  it("keeps ha-alert's close button unless an action is given", async () => {
    customElements.define("ha-alert", class extends HTMLElement {});
    const plain = await draw<KitAlert>(Alert({ onDismiss: () => undefined }, "Saved"), "kit-alert");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await plain.updateComplete;
    expect(plain.shadowRoot!.querySelector('slot[name="action"]')).toBeNull();
    const acting = await draw<KitAlert>(Alert({ action: "Undo" }, "Deleted"), "kit-alert");
    await acting.updateComplete;
    expect(acting.shadowRoot!.querySelector('slot[name="action"]')).not.toBeNull();
  });

  it("closes a dialog only on its own closed event", async () => {
    customElements.define("ha-dialog", class extends HTMLElement {});
    let closed = 0;
    const dialog = await draw<KitDialog>(Dialog({ open: true, onClose: () => closed++ }, "Body"), "kit-dialog");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await dialog.updateComplete;
    const ha = dialog.shadowRoot!.querySelector("ha-dialog")!;
    const inner = document.createElement("span");
    ha.append(inner);
    inner.dispatchEvent(new CustomEvent("closed", { bubbles: true, composed: true }));
    expect(closed).toBe(0);
    ha.dispatchEvent(new CustomEvent("closed", { bubbles: true, composed: true }));
    expect(closed).toBe(1);
    expect(dialog.open).toBe(false);
  });
});
