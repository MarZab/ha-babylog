// <junior-journal> (src/babylog/journal.ts): entries on a timeline, the add box, adding, editing and
// deleting through babylog/entry/*.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setTimeZone } from "../../src/babylog/common.js";
import "../../src/babylog/journal.js";
import type { JournalOptions, JuniorJournal } from "../../src/babylog/journal.js";
import type { Entry } from "../../src/babylog/types.js";
import { mount, settle } from "../kit/fake-hass.js";
import { $, $$, callsOf, fakeCtx, text, type TestCtx } from "./ctx.js";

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

const titles = (el: JuniorJournal) => $$(el, "li.entry").map((li) => text(li.querySelector(".meta")).replace(/ Edit Delete$/, ""));

describe("junior-journal", () => {
  it("groups entries by day, notes as their text", async () => {
    const el = await journal({ groups: true, link: true });
    expect($$(el, ".dayhead .dname b").map(text)).toEqual(["Today", "Yesterday"]);
    expect(titles(el)).toEqual(["02:00 PM", "Sleep12:00 PM – 01:30 PM · 1h 30m", "Diaper · wet + poopy09:00 AM"]);
    expect(text($(el, ".kind-comment .text"))).toBe("Bath");
  });

  it("opens the day of a heading", async () => {
    const el = await journal({ groups: true, link: true });
    $$(el, "button.dayhead")[1].click();
    expect(ctx.open).toHaveBeenCalledWith("day", "2026-12-01");
  });

  it("folds to notes and photos until Show all", async () => {
    const el = await journal({ fold: ["comment", "photo"], empty: "none" });
    expect($$(el, "li.entry")).toHaveLength(1);
    const fold = $(el, ".fold")!;
    expect(text(fold)).toContain("2 more: feeds, sleeps, diapers");
    fold.click();
    await el.updateComplete;
    expect($$(el, "li.entry")).toHaveLength(3);
    $(el, ".fold")!.click(); // back, for the other tests (it is kept while the panel is open)
    await el.updateComplete;
  });

  it("shows the empty text", async () => {
    const el = await journal({ empty: "Nothing yet." }, []);
    expect(text($(el, ".empty"))).toBe("Nothing yet.");
  });

  it("adds a note from the add box, on the day shown at 12:00", async () => {
    const el = await journal({ add: true, day: "2026-11-30" }, []);
    const changed = vi.fn();
    el.addEventListener("journal-changed", changed);
    const box = $<HTMLElement & { value: string }>(el, ".note-text")!;
    box.value = "Smiled";
    box.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect($(el, "form.note")!.classList.contains("has-text")).toBe(true);
    $(el, ".send")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([{ baby_id: "b1", kind: "comment", at: "2026-11-30T12:00", text: "Smiled" }]);
    expect(changed).toHaveBeenCalledOnce();
  });

  it("adds a bottle with its amount, now on today", async () => {
    const el = await journal({ add: true, day: "2026-12-02" }, []);
    $<HTMLButtonElement>(el, '.chip[data-kind="bottle"]')!.click();
    await el.updateComplete;
    expect(text($(el, ".ftitle"))).toContain("New bottle");
    const amount = $<HTMLElement & { value: string }>(el, ".amount wa-input")!;
    amount.value = "120";
    amount.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    $(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([
      { baby_id: "b1", kind: "bottle", at: "2026-12-02T15:00", end: null, text: null, amount_ml: 120 },
    ]);
    expect($(el, ".entry-form")).toBeNull();
  });

  it("hides the breast feed when the baby is not breastfed", async () => {
    const el = await journal({ add: true }, []);
    expect($$(el, ".chip").map(text)).toEqual(["Sleep", "Breast", "Bottle", "Diaper", "Photo"]);
    el.ctx = { ...ctx, baby: { ...ctx.baby!, settings: { breastfeeding: false } } };
    await el.updateComplete;
    expect($$(el, ".chip").map(text)).toEqual(["Sleep", "Bottle", "Diaper", "Photo"]);
  });

  it("edits a sleep: a duration moves its end", async () => {
    const el = await journal({ link: false });
    $<HTMLElement>(el, "li.kind-sleep .edit")!.click();
    await el.updateComplete;
    const [at, end] = $$<HTMLElement & { value: string }>(el, ".when wa-input");
    expect([at.value, end.value]).toEqual(["2026-12-02T12:00", "2026-12-02T13:30"]);
    const dur = $<HTMLElement & { value: string }>(el, ".dur wa-input")!;
    expect(dur.value).toBe("1h 30m");
    dur.value = "2h";
    dur.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(end.value).toBe("2026-12-02T14:00");
    $(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")).toEqual([
      { baby_id: "b1", entry_id: "s1", at: "2026-12-02T12:00", end: "2026-12-02T14:00", text: null },
    ]);
  });

  it("deletes after asking, and says when the entry is gone", async () => {
    const el = await journal({ link: false }, ENTRIES, {
      "babylog/entry/delete": () => {
        throw { code: "not_found", message: "gone" };
      },
    });
    $<HTMLElement>(el, "li.kind-diaper .del")!.click();
    await el.updateComplete;
    expect(text($(el, "li.kind-diaper .ask"))).toBe("Delete?");
    $<HTMLElement>(el, "li.kind-diaper .danger")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/delete")).toEqual([{ baby_id: "b1", entry_id: "d1" }]);
    expect(text($(el, "li.kind-diaper .err"))).toBe("This entry no longer exists (deleted in the app?).");
  });
});
