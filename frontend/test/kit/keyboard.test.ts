// Tests of the kit's KeyboardController (do not edit, `mise run kit:update` replaces this folder).

import { html, LitElement } from "lit";
import { afterEach, beforeEach, expect, it } from "vitest";

import { KeyboardController } from "../../src/kit/index.js";

class KitTypedElement extends LitElement {
  keyboard = new KeyboardController(this);

  render() {
    return html`<input id="text" /><input id="check" type="checkbox" /><textarea></textarea>`;
  }
}
customElements.define("kit-typed-element", KitTypedElement);

const INSET = "--safe-area-inset-bottom";
let view: EventTarget & { height: number; offsetTop: number; scale: number };
let el: KitTypedElement;
let outside: HTMLInputElement;

const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));
/** The keyboard covers `covered` px of the page. */
const keyboard = (covered: number) => {
  view.height = 800 - covered;
  view.dispatchEvent(new Event("resize"));
};
const field = (selector: string) => el.shadowRoot!.querySelector<HTMLElement>(selector)!;

beforeEach(async () => {
  view = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
  Object.defineProperty(window, "visualViewport", { configurable: true, value: view });
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 800 });
  outside = document.createElement("input");
  el = document.createElement("kit-typed-element") as KitTypedElement;
  document.body.append(outside, el);
  await el.updateComplete;
});

afterEach(() => {
  document.body.replaceChildren();
  delete (window as { visualViewport?: unknown }).visualViewport;
  delete (document.documentElement as { clientHeight?: unknown }).clientHeight;
});

it("sets the bottom inset to what the keyboard covers, while a field has the focus", async () => {
  field("#text").focus();
  keyboard(300);
  expect(el.style.getPropertyValue(INSET)).toContain("300px");
  view.offsetTop = 120; // the browser moved the page up to show the field
  view.dispatchEvent(new Event("scroll"));
  expect(el.style.getPropertyValue(INSET)).toContain("180px");
  field("textarea").focus(); // from field to field
  await frame();
  expect(el.style.getPropertyValue(INSET)).toContain("180px");
  field("textarea").blur(); // before, or without, the viewport's own event
  await frame();
  expect(el.style.getPropertyValue(INSET)).toBe("");
});

it("shows the field when the keyboard opens and when another gets the focus, not when the page is moved", async () => {
  const shown: string[] = [];
  for (const at of ["#text", "textarea"]) field(at).scrollIntoView = () => shown.push(at);
  field("#text").focus();
  await frame();
  expect(shown).toEqual([]);
  view.offsetTop = 120;
  keyboard(300);
  expect(shown).toEqual(["#text"]);
  view.offsetTop = 0;
  view.dispatchEvent(new Event("scroll"));
  expect(el.style.getPropertyValue(INSET)).toContain("300px");
  expect(shown).toEqual(["#text"]);
  field("textarea").focus();
  await frame();
  expect(shown).toEqual(["#text", "textarea"]);
});

it("puts back the inset the element had", () => {
  el.style.setProperty(INSET, "34px");
  field("#text").focus();
  keyboard(300);
  keyboard(0);
  expect(el.style.getPropertyValue(INSET)).toBe("34px");
  keyboard(300);
  el.remove();
  expect(el.style.getPropertyValue(INSET)).toBe("34px");
});

it("does nothing for a field elsewhere, one without a keyboard, or when zoomed in", () => {
  outside.focus();
  keyboard(300);
  expect(el.style.getPropertyValue(INSET)).toBe("");
  field("#check").focus();
  keyboard(300);
  expect(el.style.getPropertyValue(INSET)).toBe("");
  field("#text").focus();
  view.scale = 2;
  keyboard(400);
  expect(el.style.getPropertyValue(INSET)).toBe("");
});
