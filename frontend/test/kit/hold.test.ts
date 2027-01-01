// Tests of the kit's hold() (do not edit, `mise run kit:update` replaces this folder).

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { hold, type HoldOptions } from "../../src/kit/hold.js";

let el: HTMLElement;
let told: string[];

const press = (type: string, x = 0, more: PointerEventInit = {}) => {
  const ev = new PointerEvent(type, {
    bubbles: true, cancelable: true, composed: true, pointerId: 1, isPrimary: true, pointerType: "touch",
    clientX: x, clientY: 0, ...more,
  });
  el.dispatchEvent(ev);
  return ev;
};
const fire = (type: string) => {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
};
const listen = (options: HoldOptions = {}) =>
  el.addEventListener("pointerdown", (ev) =>
    hold(ev, {
      onHold: () => told.push("hold"),
      onMove: (e) => told.push(`move ${e.clientX}`),
      onEnd: (dropped) => told.push(dropped ? "dropped" : "taken away"),
      ...options,
    }),
  );

beforeEach(() => {
  vi.useFakeTimers();
  told = [];
  el = document.createElement("div");
  document.body.append(el);
  el.addEventListener("click", () => told.push("click"));
});

afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  document.body.replaceChildren();
});

it("vibrates when the finger is on an icon", () => {
  listen();
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  el.append(svg);
  const haptic = vi.fn();
  el.addEventListener("haptic", haptic);
  svg.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, composed: true, pointerId: 1, isPrimary: true, pointerType: "touch" }),
  );
  vi.advanceTimersByTime(450);
  expect(haptic).toHaveBeenCalledOnce();
  press("pointerup");
});

it("holds a finger that stays put, follows it, and swallows the click of the lift", () => {
  listen();
  el.addEventListener("haptic", (ev) => told.push(`haptic ${(ev as CustomEvent).detail}`));
  press("pointerdown");
  press("pointermove", 6);
  expect(fire("touchmove")).toBe(false); // still perhaps a scroll
  vi.advanceTimersByTime(450);
  const sheet = vi.fn(); // it would follow the finger
  document.addEventListener("touchmove", sheet);
  expect(fire("touchmove")).toBe(true);
  document.removeEventListener("touchmove", sheet);
  expect(sheet).not.toHaveBeenCalled();
  expect(fire("selectstart")).toBe(true);
  expect(fire("contextmenu")).toBe(true);
  press("pointermove", 50);
  press("pointerup", 50);
  expect(fire("touchmove")).toBe(false);
  expect(fire("click")).toBe(true);
  expect(told).toEqual(["haptic medium", "hold", "move 50", "dropped"]);
  vi.advanceTimersByTime(400);
  fire("click");
  expect(told.at(-1)).toBe("click"); // the next tap is one again
  expect(fire("contextmenu")).toBe(false);
});

it("leaves a tap and a scroll alone", () => {
  listen();
  press("pointerdown");
  press("pointerup");
  fire("click");
  press("pointerdown");
  press("pointermove", 11);
  vi.advanceTimersByTime(1000);
  expect(fire("touchmove")).toBe(false);
  expect(fire("contextmenu")).toBe(false);
  expect(told).toEqual(["click"]);
});

it("says when the browser took the touch away, and ignores a mouse and a second finger", () => {
  listen({ delay: 100 });
  press("pointerdown", 0, { pointerType: "mouse" });
  press("pointerdown", 0, { isPrimary: false });
  vi.advanceTimersByTime(100);
  expect(told).toEqual([]);
  press("pointerdown");
  vi.advanceTimersByTime(100);
  press("pointerup", 0, { pointerId: 2, isPrimary: false });
  press("pointercancel");
  expect(told).toEqual(["hold", "taken away"]);
});
