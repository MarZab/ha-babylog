// Tests of the kit's swipeRow() (do not edit, `mise run kit:update` replaces this folder).

import { html, type LitElement, render } from "lit";
import { afterEach, beforeEach, expect, it } from "vitest";

import { swipeRow } from "../../src/kit/index.js";

let told: string[];
let rows: LitElement[];

const part = <T extends HTMLElement>(row: LitElement, selector: string) => row.shadowRoot!.querySelector<T>(selector)!;
/** What the browser does while a finger swipes: happy-dom does not scroll. */
const swipe = (row: LitElement, to: number) => {
  const scroller = part(row, ".scroller");
  scroller.scrollLeft = to;
  scroller.dispatchEvent(new Event("scroll"));
};
const isOpen = (row: LitElement) => !part(row, ".actions").hasAttribute("inert");

beforeEach(async () => {
  told = [];
  render(
    [1, 2].map((n) =>
      swipeRow(html`<p @click=${() => told.push(`row ${n}`)}>Row ${n}</p>`, [
        { label: "Used", run: () => told.push(`used ${n}`) },
        { label: "Delete", danger: true, run: () => told.push(`deleted ${n}`) },
      ]),
    ),
    document.body,
  );
  rows = [...document.body.querySelectorAll<LitElement>("kit-swipe-row")];
  await Promise.all(rows.map((r) => r.updateComplete));
  for (const row of rows) part(row, ".scroller").scrollTo = () => swipe(row, 0);
});

afterEach(() => render(null, document.body));

it("swiping shows the actions and does nothing by itself; a tap on one does it and closes", () => {
  const [row] = rows;
  expect(isOpen(row)).toBe(false);
  swipe(row, 170);
  expect(isOpen(row)).toBe(true);
  expect(told).toEqual([]);
  part(row, "button.danger").click();
  expect(told).toEqual(["deleted 1"]);
  expect(isOpen(row)).toBe(false);
});

it("has one row open: another, or a tap elsewhere, closes it", () => {
  swipe(rows[0], 170);
  swipe(rows[1], -170); // right to left
  expect(rows.map(isOpen)).toEqual([false, true]);
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
  expect(rows.map(isOpen)).toEqual([false, false]);
});

it("a tap or a long press on an open row only closes it, whatever is in the row", () => {
  const [row] = rows;
  row.querySelector("p")!.className = "actions"; // the panel's own class
  row.querySelector("p")!.addEventListener("pointerdown", () => told.push("pressed"));
  swipe(row, 170);
  row.querySelector("p")!.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
  row.querySelector("p")!.click();
  expect(told).toEqual([]);
  expect(isOpen(row)).toBe(false);
  row.querySelector("p")!.click();
  expect(told).toEqual(["row 1"]);
});

it("does not open again while it scrolls back", () => {
  const [row] = rows;
  swipe(row, 170);
  part(row, ".scroller").scrollTo = () => {}; // smooth: the scrolling comes after
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
  swipe(row, 90);
  expect(isOpen(row)).toBe(false);
  swipe(row, 0);
  swipe(row, 170);
  expect(isOpen(row)).toBe(true);
});

it("keeps a sideways touch to itself, also when it starts a little up or down", () => {
  const seen: number[] = [];
  const follow = (ev: Event) => seen.push((ev as Event & { touches: { clientY: number }[] }).touches[0].clientY);
  document.addEventListener("touchmove", follow); // a bottom sheet around the row
  const touch = (type: string, clientX: number, clientY: number) =>
    part(rows[0], ".row").dispatchEvent(
      Object.assign(new Event(type, { bubbles: true, composed: true }), { touches: [{ clientX, clientY }] }),
    );
  touch("touchstart", 0, 0);
  touch("touchmove", 0, 1);
  touch("touchmove", -20, 5);
  touch("touchmove", -90, 40);
  expect(seen).toEqual([]);
  touch("touchstart", 0, 0);
  touch("touchmove", -1, 0);
  touch("touchmove", -2, 9);
  touch("touchmove", -60, 30);
  expect(seen).toEqual([9, 30]); // down: the sheet's
  document.removeEventListener("touchmove", follow);
});
