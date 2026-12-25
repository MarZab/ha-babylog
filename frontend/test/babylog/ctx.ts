// Test helpers for the Junior panel's tabs: a Ctx as the panel builds it (junior-panel.ts, _ctx), its
// ws answered by fakeHass (every call recorded), and lookups in an element's shadow root.

import type { LitElement } from "lit";
import { vi } from "vitest";

import { locOf } from "../../src/babylog/common.js";
import type { Baby, Ctx } from "../../src/babylog/types.js";
import type { WsMessage } from "../../src/kit/types.js";
import { fakeHass, settle } from "../kit/fake-hass.js";

type Handler = (msg: WsMessage) => unknown;

export const BABY: Baby = { id: "b1", name: "Leon", first_day: "2026-11-20", settings: { breastfeeding: true }, slug: "leon" };

export interface TestCtx extends Ctx {
  calls: WsMessage[];
  open: Ctx["open"] & ReturnType<typeof vi.fn>;
}

/** A ctx whose ws answers from `handlers` by type (an unknown type rejects, as HA does). */
export function fakeCtx(handlers: Record<string, Handler> = {}, over: Partial<Ctx> = {}): TestCtx {
  const hass = fakeHass(handlers);
  return {
    hass,
    lang: "en",
    loc: locOf("en"),
    babyId: BABY.id,
    baby: BABY,
    babies: [BABY],
    date: "2026-12-02",
    ws: <T>(type: string, data: Record<string, unknown> = {}) => hass.callWS<T>({ type, baby_id: BABY.id, ...data }),
    open: vi.fn(),
    narrow: false,
    ...over,
    calls: hass.calls,
  } as TestCtx;
}

/** The ws calls of one type, without the type. */
export const callsOf = (ctx: { calls: WsMessage[] }, type: string): Record<string, unknown>[] =>
  ctx.calls.filter((c) => c.type === type).map(({ type: _t, ...rest }) => rest);

export const $ = <T extends Element = HTMLElement>(el: LitElement, sel: string): T | null => el.shadowRoot!.querySelector<T>(sel);
export const $$ = <T extends Element = HTMLElement>(el: LitElement, sel: string): T[] => [...el.shadowRoot!.querySelectorAll<T>(sel)];

/** Tap outside the dialog in `el`, or press Escape: Web Awesome's in Home Assistant's asks to close. */
export async function leave(el: LitElement): Promise<void> {
  const inside = $(el, "ha-adaptive-dialog")!.shadowRoot!.querySelector("ha-dialog, ha-bottom-sheet")!;
  inside.shadowRoot!.querySelector<HTMLElement & { open: boolean }>("wa-dialog, wa-drawer")!.open = false;
  await settle(el);
}

/** The text of an element, its whitespace collapsed. */
export const text = (el: Element | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

/** A promise and its resolve, for a ws answer that arrives when the test says so. */
export function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Every element below `root`, in shadow roots too. */
const deep = (root: ParentNode): Element[] => [...root.querySelectorAll("*")].flatMap((e) => [e, ...(e.shadowRoot ? deep(e.shadowRoot) : [])]);
const toastEl = (): LitElement | undefined => deep(document).find((e) => e.localName.endsWith("kit-toast")) as LitElement | undefined;

/** The kit's toast as shown now: its text, whether it is an error, and its button; or null. */
export async function toast(): Promise<{ text: string; error: boolean; button: HTMLButtonElement } | null> {
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); // the kit waits a frame
  const el = toastEl();
  await el?.updateComplete;
  const box = el && $(el, ".toast:not(.empty)");
  if (!box) return null;
  return { text: text(box.querySelector(".text")), error: box.classList.contains("error"), button: box.querySelector("button")! };
}
