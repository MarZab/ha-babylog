// Tests of the kit's field helpers (from ha-integration-kit; do not edit, `mise run kit:update`
// replaces frontend/test/kit/).
import "@home-assistant/webawesome/dist/components/input/input.js";
import "@home-assistant/webawesome/dist/components/option/option.js";
import "@home-assistant/webawesome/dist/components/select/select.js";
import { html, render } from "lit";
import { afterEach, describe, expect, it } from "vitest";

import { checkedOf, type Field, options, valueOf } from "../../src/kit/index.js";

afterEach(() => document.body.replaceChildren());

const eventFrom = (target: EventTarget | null): Event => ({ target }) as unknown as Event;

describe("fields", () => {
  it("valueOf reads a field's value, an empty wa-input's null as an empty string", async () => {
    const input = document.body.appendChild(document.createElement("wa-input")) as Field;
    await input.updateComplete;
    input.value = null;
    expect(valueOf(eventFrom(input))).toBe("");
    input.value = "milk";
    expect(valueOf(eventFrom(input))).toBe("milk");
    expect(valueOf(eventFrom(null))).toBe("");
  });

  it("checkedOf reads a checkbox or switch", () => {
    expect(checkedOf(eventFrom({ checked: true } as unknown as EventTarget))).toBe(true);
    expect(checkedOf(eventFrom({ checked: false } as unknown as EventTarget))).toBe(false);
    expect(checkedOf(eventFrom(document.createElement("div")))).toBe(false);
  });

  it("options draws a wa-select's options", async () => {
    const list = [
      { value: "a", label: "Apple" },
      { value: "b", label: "Banana", disabled: true },
    ];
    render(html`<wa-select value="a">${options(list)}</wa-select>`, document.body);
    const found = [...document.body.querySelectorAll("wa-option")];
    expect(found.map((o) => [o.getAttribute("value"), o.textContent, o.hasAttribute("disabled")])).toEqual([
      ["a", "Apple", false],
      ["b", "Banana", true],
    ]);
  });
});
