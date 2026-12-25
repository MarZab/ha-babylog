// <junior-journal> (src/babylog/journal.ts): entries by day, each opening the
// entry sheet (which edits and deletes), and photos dropped on it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setTimeZone } from "../../src/babylog/common.js";
import "../../src/babylog/journal.js";
import type { EntryRequest } from "../../src/babylog/entry-open.js";
import type { JournalOptions, JuniorJournal } from "../../src/babylog/journal.js";
import type { Entry } from "../../src/babylog/types.js";
import { mount, settle } from "../kit/fake-hass.js";
import { $, $$, fakeCtx, text, type TestCtx } from "./ctx.js";

const ENTRIES: Partial<Entry>[] = [
  { id: "n1", at: "2026-12-02T14:00:00+00:00", date: "2026-12-02", text: "Bath" },
  { id: "s1", kind: "sleep", at: "2026-12-02T12:00:00+00:00", end: "2026-12-02T13:30:00+00:00", date: "2026-12-02" },
  { id: "d1", kind: "diaper", at: "2026-12-01T09:00:00+00:00", date: "2026-12-01", wet: true, pooped: true },
];

let ctx: TestCtx;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-02T15:00:00Z"), toFake: ["Date"] });
  setTimeZone("UTC");
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

async function journal(options: JournalOptions, entries = ENTRIES, handlers = {}): Promise<JuniorJournal> {
  ctx = fakeCtx({ "babylog/entry/add": () => ({}), "babylog/entry/update": () => ({}), "babylog/entry/delete": () => ({}), ...handlers });
  const el = await mount<JuniorJournal>("junior-journal", { ctx, options, entries });
  await settle(el);
  return el;
}

const titles = (el: JuniorJournal) => $$(el, "li.entry .line").map(text);

describe("junior-journal", () => {
  it("groups entries by day, notes as their text", async () => {
    const el = await journal({ groups: true, link: true });
    expect($$(el, ".dayhead b").map(text)).toEqual(["Today", "Yesterday"]);
    expect(titles(el)).toEqual(["Bath 02:00 PM", "Slept 1h 30muntil 01:30 PM 12:00 PM", "Wet and poopy diaper 09:00 AM"]);
  });

  it("opens the day of a heading", async () => {
    const el = await journal({ groups: true, link: true });
    $$(el, "button.dayhead")[1].click();
    expect(ctx.open).toHaveBeenCalledWith("day", "2026-12-01");
  });

  it("shows the empty text", async () => {
    const el = await journal({ empty: "Nothing yet." }, []);
    expect(text($(el, ".empty"))).toBe("Nothing yet.");
  });

  it("opens the entry sheet for a tapped entry, writing nothing itself", async () => {
    const el = await journal({ link: false });
    let req: EntryRequest | null = null;
    el.addEventListener("entry-edit", (e) => (req = (e as CustomEvent<EntryRequest>).detail));
    $<HTMLElement>(el, "li.kind-sleep .line")!.click();
    await el.updateComplete;
    expect(req).toMatchObject({ kind: "sleep", mode: "edit" });
    expect(req!.entry?.id).toBe("s1");
    expect(ctx.calls).toEqual([]);
  });

  it("adds dropped photos to the baby and day they were dropped on, counting two drops together", async () => {
    const el = await journal({ add: true, day: "2026-12-01" });
    const sent: URLSearchParams[] = [];
    const waiting: (() => void)[] = [];
    ctx.hass.fetchWithAuth = vi.fn((url: string) => {
      sent.push(new URL(url, "http://ha").searchParams);
      return new Promise<Response>((resolve) => waiting.push(() => resolve(new Response("{}"))));
    }) as never;
    const changed = vi.fn();
    el.addEventListener("journal-changed", changed);
    const drop = (...names: string[]): void => {
      const ev = new Event("drop", { cancelable: true });
      Object.assign(ev, { dataTransfer: { files: names.map((n) => new File(["x"], n, { type: "image/jpeg" })) } });
      el.dispatchEvent(ev);
    };
    drop("a.jpg", "b.jpg");
    drop("c.jpg");
    expect(el._uploading).toBe(3);
    el.ctx = { ...ctx, babyId: "b2" };
    el.options = { add: true, day: "2026-11-30" };
    await settle(el);
    while (waiting.length) {
      waiting.shift()!();
      await settle(el);
    }
    expect(sent.map((q) => [q.get("baby_id"), q.get("default_at")])).toEqual(Array(3).fill(["b1", "2026-12-01T12:00"]));
    expect(el._uploading).toBe(0);
    expect(changed).toHaveBeenCalledTimes(2);
  });
});
