// The Day rows' buttons (quicklog.ts): the pure button/amount logic, and the writes each tap makes.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setTimeZone } from "../../src/babylog/common.js";
import "../../src/babylog/stats.js";
import {
  diaperMode, justStarted, justStopped, type JuniorQuicklog, mode, nextDiaperAt, recentDiaper, running, toNext, topValues,
} from "../../src/babylog/quicklog.js";

const FEED = ["bottle", "feeding"];
import type { EntryRequest } from "../../src/babylog/entry-open.js";
import type { DayData, Entry } from "../../src/babylog/types.js";
import { mount, settle } from "../kit/fake-hass.js";
import { $, $$, callsOf, fakeCtx, text, toast, type TestCtx } from "./ctx.js";

const NOW = new Date("2026-12-02T15:00:00Z");

const entry = (over: Partial<Entry>): Entry => ({
  id: "e1", kind: "bottle", at: "2026-12-02T14:00:00+00:00", date: "2026-12-02", ...over,
});

const day = (entries: Entry[], over: Partial<DayData> = {}): DayData => ({
  date: "2026-12-02", today: true, first_day: "2026-11-20",
  summary: { milk_ml: 420, feeds: 5, bottles: 5, milk_pct: 78, sleep_pct: 92 },
  day: { date: "2026-12-02", segments: [], events: [], sleep_min: 550, night_sleep_min: 470, day_sleep_min: 80, diapers: 6, wet: 4, poopy: 2 },
  night: { start: "19:00", end: "07:00" }, entries, now: NOW.toISOString(), prediction: null, forecast: null, ...over,
});

// MARK: pure helpers

describe("quick-log helpers", () => {
  it("finds the running session of a kind (no end, newest first)", () => {
    const feed = entry({ id: "f", kind: "bottle", end: null });
    const done = entry({ id: "d", kind: "bottle", end: "2026-12-02T13:00:00+00:00" });
    expect(running([feed, done], ["bottle", "feeding"])?.id).toBe("f");
    expect(running([done], ["bottle", "feeding"])).toBeNull();
    expect(running([entry({ kind: "sleep", end: null })], ["bottle", "feeding"])).toBeNull();
  });

  it("finds a diaper only within the 10-minute window", () => {
    const at5 = entry({ id: "a", kind: "diaper", wet: true, at: "2026-12-02T14:55:00+00:00" });
    const at20 = entry({ id: "b", kind: "diaper", wet: true, at: "2026-12-02T14:40:00+00:00" });
    expect(recentDiaper([at5], NOW.getTime())?.id).toBe("a");
    expect(recentDiaper([at20], NOW.getTime())).toBeNull();
  });

  it("knows a session started under two minutes ago", () => {
    expect(justStarted(entry({ at: "2026-12-02T14:59:00+00:00" }), NOW.getTime())).toBe(true);
    expect(justStarted(entry({ at: "2026-12-02T14:57:00+00:00" }), NOW.getTime())).toBe(false);
  });

  it("finds a session stopped within the last minute (to continue)", () => {
    const fresh = entry({ id: "s", kind: "bottle", end: "2026-12-02T14:59:40+00:00" }); // 20 s ago
    const old = entry({ id: "o", kind: "bottle", end: "2026-12-02T14:50:00+00:00" }); // 10 min ago
    expect(justStopped([fresh], FEED, NOW.getTime())?.id).toBe("s");
    expect(justStopped([old], FEED, NOW.getTime())).toBeNull();
    expect(justStopped([entry({ kind: "bottle", end: null })], FEED, NOW.getTime())).toBeNull(); // still running
  });

  it("decides what a diaper tap does", () => {
    expect(diaperMode(null, "wet")).toBe("log");
    expect(diaperMode(entry({ kind: "diaper", wet: true, pooped: false }), "wet")).toBe("clear");
    expect(diaperMode(entry({ kind: "diaper", wet: true, pooped: false }), "poopy")).toBe("add");
    expect(diaperMode(entry({ kind: "diaper", wet: false, pooped: true }), "poopy")).toBe("clear");
  });

  it("finds the most common amount and the top four", () => {
    expect(mode([120, 120, 150, 90, 120, 150])).toBe(120);
    expect(mode([])).toBeNull();
    // counts 120:3 150:2 90:1 60:1 → top four, shown low-to-high
    expect(topValues([120, 120, 150, 90, 120, 150, 60], 4)).toEqual([60, 90, 120, 150]);
    // only two feeds with amounts → two picks
    expect(topValues([120, 120, 150], 4)).toEqual([120, 150]);
  });

  it("estimates the next diaper from the recent interval", () => {
    const t = (hhmm: string): number => new Date(`2026-12-02T${hhmm}:00Z`).getTime();
    // newest-first, ~1 h apart → next is one hour past the latest
    expect(nextDiaperAt([t("14:20"), t("13:20"), t("12:20")])).toBe(t("15:20"));
    expect(nextDiaperAt([t("14:00")])).toBeNull(); // too few
    expect(nextDiaperAt([])).toBeNull();
  });

  it("formats a time-to-next", () => {
    const now = NOW.getTime();
    expect(toNext(now + 40 * 60000, now)).toBe("~40m");
    expect(toNext(now + 90 * 60000, now)).toBe("~1h 30m");
    expect(toNext(now - 5 * 60000, now)).toBe("due");
    expect(toNext(null, now)).toBe("–");
  });
});

// MARK: element

let ctx: TestCtx;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  setTimeZone("UTC");
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

async function ql(entries: Entry[], handlers: Record<string, (m: Record<string, unknown>) => unknown> = {}): Promise<JuniorQuicklog> {
  ctx = fakeCtx({ "babylog/entry/add": () => ({}), "babylog/entry/update": () => ({}), "babylog/entry/delete": () => ({ removed: 1 }), ...handlers });
  const el = await mount<JuniorQuicklog>("junior-stats", { ctx, day: day(entries) });
  await settle(el);
  return el;
}

// What each button does in full (its aria-label), and the word on it.
const labels = (el: JuniorQuicklog): string[] => $$(el, ".act").map((b) => b.getAttribute("aria-label")!);
const words = (el: JuniorQuicklog): string[] => $$(el, ".act .lab").map(text);

describe("the Day rows' buttons", () => {
  it("shows the resting labels and starts a feed / sleep / diaper", async () => {
    const el = await ql([]);
    expect(labels(el)).toEqual(["Start feeding", "Start sleep", "Wet diaper", "Poopy diaper"]);
    expect(words(el)).toEqual(["Start", "Start", "Wet", "Poopy"]);

    $<HTMLButtonElement>(el, ".act.feed")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([{ baby_id: "b1", kind: "bottle" }]);

    $<HTMLButtonElement>(el, ".act.sleep")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add").at(-1)).toEqual({ baby_id: "b1", kind: "sleep" });

    $<HTMLButtonElement>(el, ".act.wet")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add").at(-1)).toEqual({ baby_id: "b1", kind: "diaper", wet: true, pooped: false });
  });

  it("continues a feed / sleep stopped in the last minute instead of starting a new one", async () => {
    const el = await ql([
      entry({ id: "F", kind: "bottle", end: "2026-12-02T14:59:40+00:00" }), // stopped 20 s ago
      entry({ id: "S", kind: "sleep", end: "2026-12-02T14:59:30+00:00" }),
    ]);
    expect(labels(el)[0]).toBe("Start feeding"); // nothing running — a plain Start label

    $<HTMLButtonElement>(el, ".act.feed")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update").at(-1)).toEqual({ baby_id: "b1", entry_id: "F", end: null });
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([]); // no new entry

    $<HTMLButtonElement>(el, ".act.sleep")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update").at(-1)).toEqual({ baby_id: "b1", entry_id: "S", end: null });
  });

  it("opens the entry sheet to stop a running feed (nothing written here)", async () => {
    const el = await ql([entry({ id: "F", kind: "bottle", end: null })]);
    expect(labels(el)[0]).toBe("Stop feeding");

    let req: EntryRequest | null = null;
    el.addEventListener("entry-edit", (e) => (req = (e as CustomEvent<EntryRequest>).detail));
    $<HTMLButtonElement>(el, ".act.feed")!.click();
    await settle(el);
    expect(req).toMatchObject({ kind: "bottle", mode: "edit", quick: true, endNow: true, title: "How much did he eat?" });
    expect(req!.entry?.id).toBe("F");
    expect(callsOf(ctx, "babylog/entry/update")).toEqual([]); // the sheet does the write when saved
  });

  it("opens the sheet for a just-started sleep (to adjust or undo a mis-tap)", async () => {
    const el = await ql([entry({ id: "S", kind: "sleep", end: null, at: "2026-12-02T14:59:00+00:00" })]);
    let req: EntryRequest | null = null;
    el.addEventListener("entry-edit", (e) => (req = (e as CustomEvent<EntryRequest>).detail));
    $<HTMLButtonElement>(el, ".act.sleep")!.click();
    await settle(el);
    expect(req).toMatchObject({ kind: "sleep", mode: "edit", quick: true, endNow: true });
    expect(callsOf(ctx, "babylog/entry/update")).toEqual([]); // not stopped until the sheet saves
  });

  it("stops a long-running sleep straight away, no sheet", async () => {
    const el = await ql([entry({ id: "S", kind: "sleep", end: null, at: "2026-12-02T13:36:00+00:00" })]);
    expect(labels(el)[1]).toBe("Stop sleep");
    $<HTMLButtonElement>(el, ".act.sleep")!.click();
    await settle(el);
    expect($(el, ".sheet")).toBeNull();
    expect(callsOf(ctx, "babylog/entry/update")[0]).toEqual({ baby_id: "b1", entry_id: "S", end: "2026-12-02T15:00" });
  });

  it("clears / adds to a recent diaper, with a toast to undo a clear", async () => {
    const el = await ql([entry({ id: "D", kind: "diaper", wet: true, pooped: false, text: "rash", at: "2026-12-02T14:56:00+00:00" })]);
    expect(labels(el).slice(2)).toEqual(["Clear wet from the 02:56 PM diaper", "Add poopy to the 02:56 PM diaper"]);
    expect(words(el).slice(2)).toEqual(["Clear", "Add"]);

    // Add poopy to the same diaper.
    $<HTMLButtonElement>(el, ".act.poopy")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update").at(-1)).toEqual({ baby_id: "b1", entry_id: "D", pooped: true });

    // Clear wet: a wet-only diaper is deleted, and a toast offers undo.
    $<HTMLButtonElement>(el, ".act.wet")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/delete").at(-1)).toEqual({ baby_id: "b1", entry_id: "D" });
    const shown = await toast();
    expect(shown?.text).toBe("Cleared wet diaper");

    shown!.button.click(); // Undo re-adds the diaper
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add").at(-1)).toMatchObject({ kind: "diaper", wet: true, pooped: false, text: "rash" });
  });

  it("undoes clearing one side of a diaper, also while another button is writing", async () => {
    const el = await ql([entry({ id: "D", kind: "diaper", wet: true, pooped: true, at: "2026-12-02T14:56:00+00:00" })]);
    $<HTMLButtonElement>(el, ".act.poopy")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update").at(-1)).toEqual({ baby_id: "b1", entry_id: "D", pooped: false });
    const shown = await toast();
    expect(shown?.text).toBe("Cleared poopy diaper");
    el._busy = "feed";
    shown!.button.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update").at(-1)).toEqual({ baby_id: "b1", entry_id: "D", pooped: true });
  });

  it("says once, in the toast, why an undo failed", async () => {
    const el = await ql([entry({ id: "D", kind: "diaper", wet: true, pooped: false, at: "2026-12-02T14:56:00+00:00" })]);
    $<HTMLButtonElement>(el, ".act.wet")!.click();
    await settle(el);
    const shown = await toast();
    ctx.ws = (() => Promise.reject({ code: "failed", message: "The database is closed" })) as TestCtx["ws"];
    shown!.button.click();
    await settle(el);
    expect(await toast()).toMatchObject({ text: "The database is closed", error: true });
    expect($(el, ".err")).toBeNull();
  });

  // Just after midnight: nothing is logged today yet, the last ones are yesterday's.
  const midnight = async (last: Entry[]): Promise<JuniorQuicklog> => {
    vi.setSystemTime(new Date("2026-12-02T00:05:00Z"));
    const el = await ql([]);
    el.day = day([], { last });
    await settle(el);
    return el;
  };

  it("stops a feed and a sleep that started before midnight, and starts no second one", async () => {
    const el = await midnight([
      entry({ id: "F", at: "2026-12-01T23:55:00+00:00", end: null }),
      entry({ id: "N", kind: "sleep", at: "2026-12-01T20:00:00+00:00", end: null }),
    ]);
    expect(labels(el).slice(0, 2)).toEqual(["Stop feeding", "Stop sleep"]);

    let req: EntryRequest | null = null;
    el.addEventListener("entry-edit", (e) => (req = (e as CustomEvent<EntryRequest>).detail));
    $<HTMLButtonElement>(el, ".act.feed")!.click();
    await settle(el);
    expect(req!.entry?.id).toBe("F");

    $<HTMLButtonElement>(el, ".act.sleep")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")[0]).toEqual({ baby_id: "b1", entry_id: "N", end: "2026-12-02T00:05" });
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([]);
  });

  it("clears / adds to a diaper from just before midnight, and continues a feed just stopped", async () => {
    const el = await midnight([
      entry({ id: "F", at: "2026-12-01T23:40:00+00:00", end: "2026-12-02T00:04:30+00:00" }),
      entry({ id: "D", kind: "diaper", wet: true, pooped: false, at: "2026-12-01T23:57:00+00:00" }),
    ]);
    expect(labels(el)).toEqual(["Start feeding", "Start sleep", "Clear wet from the 11:57 PM diaper", "Add poopy to the 11:57 PM diaper"]);
    $<HTMLButtonElement>(el, ".act.poopy")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update").at(-1)).toEqual({ baby_id: "b1", entry_id: "D", pooped: true });
    $<HTMLButtonElement>(el, ".act.feed")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update").at(-1)).toEqual({ baby_id: "b1", entry_id: "F", end: null });
  });
});
