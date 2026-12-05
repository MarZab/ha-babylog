// Tests of the kit's Home Assistant elements (from ha-integration-kit; do not edit,
// `mise run kit:update` replaces frontend/test/kit/): Home Assistant's own source
// (frontend/src/kit/ha/, copied by the kit's tools/ha_elements.py), with the same interface and
// behaviour as in Home Assistant.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { ResizeController } from "@lit-labs/observers/resize-controller.js";
import { mdiCog } from "@mdi/js";
import type { LitElement, PropertyDeclaration } from "lit";
import { afterEach, describe, expect, it } from "vitest";

import { HaButton } from "../../src/kit/ha/button.js";
import { HaCheckbox } from "../../src/kit/ha/checkbox.js";
import { HaDialog } from "../../src/kit/ha/dialog.js";
import "../../src/kit/ha/dialog-footer.js";
import { HaDropdown } from "../../src/kit/ha/dropdown.js";
import { HaDropdownItem } from "../../src/kit/ha/dropdown-item.js";
import { HaIconButton } from "../../src/kit/ha/icon-button.js";
import { HaInput } from "../../src/kit/ha/input.js";
import { HaSelect } from "../../src/kit/ha/select.js";
import { HaSlider } from "../../src/kit/ha/slider.js";
import "../../src/kit/ha/split-panel.js";
import { HaSwitch } from "../../src/kit/ha/switch.js";
import { HaTabGroup } from "../../src/kit/ha/tab-group.js";
import "../../src/kit/ha/tab-group-tab.js";
import { HaTooltip } from "../../src/kit/ha/tooltip.js";

// Vitest resolves packages with Node's conditions, where Lit's isServer is true and
// @lit-labs/observers' ResizeController (ha-dialog's scroll fades) has no ResizeObserver: give
// it one, as it has in a browser (a no-op when the tests resolve with the browser's conditions).
type Observed = { _observer?: ResizeObserver; handleChanges(e: unknown): void; _host: LitElement };
for (const name of ["observe", "unobserve"] as const) {
  const original = ResizeController.prototype[name];
  ResizeController.prototype[name] = function (this: ResizeController, target: Element) {
    const self = this as unknown as Observed;
    self._observer ??= new ResizeObserver((entries) => {
      self.handleChanges(entries);
      self._host.requestUpdate();
    });
    return original.call(this, target);
  };
}

const HA = resolve(import.meta.dirname, "../../src/kit/ha");
const files = readdirSync(HA).filter((f) => f.endsWith(".ts"));

type Reactive = typeof LitElement & { elementProperties: Map<PropertyKey, PropertyDeclaration> };

/** The properties a copied file declares, as Home Assistant's decorators did: name and options. */
function declared(source: string): { name: string; decorator: string; options: string }[] {
  const out = [];
  for (const m of source.matchAll(/^\s*decorate\(\[(.*)\], \w+\.prototype, "(\w+)"\);$/gm)) {
    const own = /^(property|state)\((.*?)\)(?:, |$)/.exec(m[1]);
    if (own) out.push({ name: m[2], decorator: own[1], options: own[2] });
  }
  return out;
}

const mounted: Element[] = [];
async function mount<T extends LitElement>(tag: string, setup?: (el: T) => void): Promise<T> {
  const el = document.createElement(tag) as T;
  setup?.(el);
  document.body.append(el);
  mounted.push(el);
  await el.updateComplete;
  return el;
}
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

describe("the kit's Home Assistant elements", () => {
  it("are all registered under Home Assistant's names", async () => {
    // every element file the kit carries registers its element
    for (const file of files) {
      const tag = `ha-${file.slice(0, -3)}`;
      await import(`../../src/kit/ha/${file.slice(0, -3)}.ts`);
      expect(customElements.get(tag), tag).toBeDefined();
    }
    expect(customElements.get("ha-button")).toBe(HaButton);
    expect(customElements.get("ha-dialog")).toBe(HaDialog);
    expect(customElements.get("ha-icon-button")).toBe(HaIconButton);
    expect(customElements.get("ha-input")).toBe(HaInput);
    expect(customElements.get("ha-select")).toBe(HaSelect);
  });

  // That each copy declares the properties Home Assistant's file does is the kit's
  // tools/ha_elements.py's check (it reads Home Assistant's source); here: the declarations work.
  it("have the properties their copied files declare", async () => {
    let count = 0;
    for (const file of files) {
      const tag = `ha-${file.slice(0, -3)}`;
      await import(`../../src/kit/ha/${file.slice(0, -3)}.ts`);
      const ctor = customElements.get(tag) as Reactive;
      for (const { name, decorator, options } of declared(readFileSync(resolve(HA, file), "utf8"))) {
        const prop = ctor.elementProperties.get(name);
        expect(prop, `${tag}.${name}`).toBeDefined();
        if (decorator === "state") {
          expect(prop!.state, `${tag}.${name}`).toBe(true);
          continue;
        }
        const attribute = /attribute: (false|"[^"]*")/.exec(options)?.[1];
        const expected = attribute ? JSON.parse(attribute) : true;
        expect(prop!.attribute ?? true, `${tag}.${name}`).toBe(expected);
        expect(Boolean(prop!.reflect), `${tag}.${name}`).toBe(/reflect: true/.test(options));
        count++;
      }
    }
    expect(count).toBeGreaterThan(70);
  });

  it("have Home Assistant's interface", () => {
    const props = (c: unknown) => [...(c as Reactive).elementProperties.keys()];
    expect(props(HaIconButton)).toEqual(
      expect.arrayContaining(["path", "label", "disabled", "hideTitle", "selected", "href"]),
    );
    expect(props(HaDialog)).toEqual(
      expect.arrayContaining(["open", "type", "width", "headerTitle", "headerSubtitle"]),
    );
    expect(props(HaDialog)).toEqual(
      expect.arrayContaining(["preventScrimClose", "flexContent", "withoutHeader"]),
    );
    expect(props(HaSwitch)).toContain("haptic");
    expect(props(HaTabGroup)).toEqual(expect.arrayContaining(["sortable", "handleSelector"]));
    expect(props(HaSelect)).toEqual(
      expect.arrayContaining(["options", "label", "helper", "value", "clearable"]),
    );
    expect(props(HaInput)).toEqual(
      expect.arrayContaining(["label", "value", "type", "appearance", "withClear", "hint"]),
    );
    expect((HaDialog as Reactive).elementProperties.get("headerTitle")!.attribute).toBe(
      "header-title",
    );
  });

  it("have Home Assistant's defaults", () => {
    expect(new HaButton().variant).toBe("brand");
    expect(new HaCheckbox().variant).toBe("brand");
    expect(new HaSlider().size).toBe("s");
    expect(new HaSlider().withTooltip).toBe(true);
    expect(new HaTooltip().showDelay).toBe(350);
    expect(new HaTabGroup().tabTag).toBe("ha-tab-group-tab");
    expect(new HaDropdown().dropdownItemTag).toBe("ha-dropdown-item");
    expect(new HaDialog().width).toBe("medium");
    expect(new HaInput().appearance).toBe("material");
  });
});

describe("ha-button", () => {
  it("passes aria-pressed to its inner button", async () => {
    const button = await mount<HaButton>("ha-button", (b) => b.setAttribute("aria-pressed", "true"));
    const inner = button.shadowRoot!.querySelector("button")!;
    expect(inner.getAttribute("aria-pressed")).toBe("true");
    button.ariaPressed = "false";
    await button.updateComplete;
    expect(inner.getAttribute("aria-pressed")).toBe("false");
    button.ariaPressed = null;
    await button.updateComplete;
    expect(inner.hasAttribute("aria-pressed")).toBe(false);
  });
});

describe("ha-switch", () => {
  it("fires Home Assistant's haptic event when it has haptic", async () => {
    const sw = await mount<HaSwitch>("ha-switch", (s) => (s.haptic = true));
    const haptics: unknown[] = [];
    document.body.addEventListener("haptic", (e) => haptics.push((e as CustomEvent).detail));
    sw.dispatchEvent(new Event("change"));
    expect(haptics).toEqual(["light"]);
  });
});

describe("ha-checkbox", () => {
  it("keeps its value when unchecked", async () => {
    const box = await mount<HaCheckbox>("ha-checkbox", (b) => (b.value = "x"));
    expect(box.checked).toBe(false);
    expect(box.value).toBe("x");
  });
});

describe("ha-icon-button", () => {
  it("draws its path in an ha-svg-icon and is labelled", async () => {
    const button = await mount<HaIconButton>("ha-icon-button", (b) => {
      b.path = mdiCog;
      b.label = "Settings";
    });
    const inner = button.shadowRoot!.querySelector("ha-button") as HaButton;
    await inner.updateComplete;
    expect(inner.getAttribute("appearance")).toBe("plain");
    expect(inner.title).toBe("Settings");
    const icon = button.shadowRoot!.querySelector("ha-svg-icon") as LitElement;
    await icon.updateComplete;
    expect(icon.shadowRoot!.querySelector("path")!.getAttribute("d")).toBe(mdiCog);
    button.hideTitle = true;
    await button.updateComplete;
    expect(inner.title).toBe("");
  });
});

describe("ha-dropdown", () => {
  it("has ha-dropdown-item items and marks its ha-icon-button trigger", async () => {
    const dropdown = await mount<HaDropdown>("ha-dropdown", (d) => {
      d.innerHTML = `<ha-icon-button slot="trigger" label="Menu"></ha-icon-button>
        <ha-dropdown-item value="a">A</ha-dropdown-item>
        <ha-dropdown-item value="b" type="checkbox" checked>B</ha-dropdown-item>`;
    });
    const items = [...dropdown.querySelectorAll<HaDropdownItem>("ha-dropdown-item")];
    expect(items.every((i) => i instanceof HaDropdownItem)).toBe(true);
    await items[1].updateComplete;
    expect(items[1].getAttribute("aria-checked")).toBe("true");
    expect(items[1].shadowRoot!.querySelector("ha-svg-icon#check")).not.toBeNull();
    const trigger = dropdown.querySelector("ha-icon-button") as HaIconButton;
    dropdown.open = true;
    await dropdown.updateComplete;
    await new Promise((r) => setTimeout(r, 50));
    expect(trigger.selected).toBe(true);
    dropdown.open = false;
    await dropdown.updateComplete;
    await new Promise((r) => setTimeout(r, 50));
    expect(trigger.selected).toBe(false);
  });
});

describe("ha-dialog", () => {
  it("opens and closes, firing opened and closed", async () => {
    const events: string[] = [];
    const dialog = await mount<HaDialog>("ha-dialog", (d) => {
      d.headerTitle = "Title";
      d.innerHTML = `<p>Body</p><ha-dialog-footer slot="footer"></ha-dialog-footer>`;
      for (const e of ["opened", "after-show", "closed"]) {
        d.addEventListener(e, () => events.push(e));
      }
    });
    const header = dialog.shadowRoot!.querySelector("ha-dialog-header")!;
    expect(header.querySelector("#ha-dialog-title")!.textContent!.trim()).toBe("Title");
    const close = header.querySelector("ha-icon-button") as HaIconButton;
    expect(close.label).toBe("Close");
    dialog.open = true;
    await dialog.updateComplete;
    await new Promise((r) => setTimeout(r, 400));
    expect(events).toContain("opened");
    dialog.open = false;
    await dialog.updateComplete;
    await new Promise((r) => setTimeout(r, 400));
    expect(events).toContain("closed");
  });
});

describe("ha-select", () => {
  it("shows its options as ha-dropdown-items and fires selected", async () => {
    const select = await mount<HaSelect>("ha-select", (s) => {
      s.label = "Mode";
      s.options = [
        { value: "a", label: "Auto" },
        { value: "m", label: "Manual" },
      ];
      s.value = "m";
    });
    const items = [...select.shadowRoot!.querySelectorAll<HaDropdownItem>("ha-dropdown-item")];
    expect(items.map((i) => i.textContent!.trim())).toEqual(["Auto", "Manual"]);
    expect(items[1].selected).toBe(true);
    const field = select.shadowRoot!.querySelector("ha-picker-field") as LitElement & {
      value?: string;
      label?: string;
    };
    expect(field.value).toBe("Manual");
    expect(field.label).toBe("Mode");
    const selected: unknown[] = [];
    select.addEventListener("selected", (e) => selected.push((e as CustomEvent).detail.value));
    select.shadowRoot!.querySelector("ha-dropdown")!.dispatchEvent(
      new CustomEvent("wa-select", { detail: { item: items[0] } }),
    );
    expect(selected).toEqual(["a"]);
  });
});

describe("ha-input", () => {
  it("is Web Awesome's input with Home Assistant's label and value", async () => {
    const input = await mount<HaInput>("ha-input", (i) => {
      i.label = "Name";
      i.value = "Kitchen";
    });
    const inner = input.shadowRoot!.querySelector("wa-input") as LitElement & { value: string };
    expect(inner).not.toBeNull();
    await inner.updateComplete;
    expect(inner.value).toBe("Kitchen");
    // the label inside the field, as Home Assistant draws it
    const label = input.shadowRoot!.querySelector('slot[name="label"]')!;
    expect(label.textContent!.trim()).toBe("Name");
    expect(inner.classList.contains("no-label")).toBe(false);
    input.value = "Hall";
    await input.updateComplete;
    expect(inner.value).toBe("Hall");
  });
});
