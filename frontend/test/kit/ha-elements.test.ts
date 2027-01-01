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

import { HaAdaptiveDialog } from "../../src/kit/ha/adaptive-dialog.js";
import { HaBottomSheet } from "../../src/kit/ha/bottom-sheet.js";
import { HaButton } from "../../src/kit/ha/button.js";
import { HaDialog } from "../../src/kit/ha/dialog.js";
import "../../src/kit/ha/dialog-footer.js";
import { HaDropdownItem } from "../../src/kit/ha/dropdown-item.js";
import { HaIconButton } from "../../src/kit/ha/icon-button.js";
import { HaInput } from "../../src/kit/ha/input.js";
import { getTopModal } from "../../src/kit/ha/internal/open-modals.js";
import { HaSelect } from "../../src/kit/ha/select.js";
import "../../src/kit/ha/split-panel.js";
import "../../src/kit/ha/tab-group-tab.js";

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
    // the dialog's own events, not a sleep: the test times out if one never comes
    const event = (name: string) => new Promise((r) => dialog.addEventListener(name, r, { once: true }));
    const opened = event("opened");
    dialog.open = true;
    await opened;
    expect(events).toContain("opened");
    expect(events).not.toContain("closed");
    const closed = event("closed");
    dialog.open = false;
    await closed;
    expect(events.at(-1)).toBe("closed");
  });
});

describe("ha-bottom-sheet", () => {
  it("opens and closes, and is the topmost modal meanwhile", async () => {
    const sheet = await mount<HaBottomSheet>("ha-bottom-sheet", (s) => {
      s.innerHTML = "<p>Body</p>";
    });
    const event = (name: string) => new Promise((r) => sheet.addEventListener(name, r, { once: true }));
    const drawer = sheet.shadowRoot!.querySelector("wa-drawer")!;
    const opened = event("opened");
    sheet.open = true;
    await opened;
    expect(getTopModal()).toBe(drawer); // where a toast goes
    const closed = event("closed");
    sheet.open = false;
    await closed;
    expect(getTopModal()).not.toBe(drawer);
  });

  it("opens in its place again after a swipe closed it", async () => {
    const sheet = await mount<HaBottomSheet>("ha-bottom-sheet", () => {});
    const event = (name: string) => new Promise((r) => sheet.addEventListener(name, r, { once: true }));
    const opened = event("opened");
    sheet.open = true;
    await opened;
    sheet.style.setProperty("--dialog-transform", "translateY(220px)"); // where the finger let go
    const closed = event("closed");
    sheet.open = false;
    await closed;
    expect(sheet.style.getPropertyValue("--dialog-transform")).toBe("");
  });
});

describe("ha-bottom-sheet with prevent-scrim-close", () => {
  const open = async () => {
    const sheet = await mount<HaBottomSheet>("ha-bottom-sheet", (s) => {
      s.preventScrimClose = true;
    });
    const event = (name: string) => new Promise((r) => sheet.addEventListener(name, r, { once: true }));
    const opened = event("opened");
    sheet.open = true;
    await opened;
    return { sheet, closed: event("closed") };
  };

  it("stays open on Escape with the focus elsewhere, and closes with its own button", async () => {
    const { sheet, closed } = await open();
    const drawer = sheet.shadowRoot!.querySelector("wa-drawer") as HTMLElement & { open: boolean };
    const asked = new Promise<Event>((r) => drawer.addEventListener("wa-hide", r, { once: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect((await asked).defaultPrevented).toBe(true);
    expect([sheet.open, drawer.open]).toEqual([true, true]);
    const close = document.createElement("button");
    close.dataset.dialog = "close";
    drawer.append(close); // happy-dom does not take the click of a slotted one through the drawer
    close.click();
    await closed;
    expect(sheet.open).toBe(false);
  });

  it("closes when its open is set to false", async () => {
    const { sheet, closed } = await open();
    sheet.open = false;
    await closed;
  });
});

describe("ha-adaptive-dialog", () => {
  const on = async (width: number) => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) =>
      Object.assign(new EventTarget(), {
        media: query,
        matches: width <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? -1),
      })) as unknown as typeof window.matchMedia;
    try {
      return await mount<HaAdaptiveDialog>("ha-adaptive-dialog", (d) => {
        d.headerTitle = "Title";
      });
    } finally {
      window.matchMedia = original;
    }
  };

  it("is a dialog on a large screen and a bottom sheet on a phone", async () => {
    const large = (await on(1200)).shadowRoot!;
    expect(large.querySelector("ha-dialog")).toBeInstanceOf(HaDialog);
    expect(large.querySelector("ha-bottom-sheet")).toBeNull();
    const phone = (await on(390)).shadowRoot!;
    expect(phone.querySelector("ha-bottom-sheet")).toBeInstanceOf(HaBottomSheet);
    expect(phone.querySelector("#ha-dialog-title")!.textContent!.trim()).toBe("Title");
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
