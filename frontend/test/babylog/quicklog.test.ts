// <junior-quicklog>: the pure button/amount logic, and the writes each tap makes.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setTimeZone } from "../../src/babylog/common.js";
import "../../src/babylog/quicklog.js";
import {
  diaperMode, justStarted, justStopped, liveDur, type JuniorQuicklog, mode, nextDiaperAt, recentDiaper, running, toNext, topValues,
} from "../../src/babylog/quicklog.js";

const FEED = ["bottle", "feeding"];
import type { DayData, Entry } from "../../src/babylog/types.js";
import { mount, settle } from "../kit/fake-hass.js";
import { $, $$, callsOf, fakeCtx, text, type TestCtx } from "./ctx.js";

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

  it("formats a live duration", () => {
    expect(liveDur(48)).toBe("0:48");
    expect(liveDur(32 * 60 + 10)).toBe("32:10");
    expect(liveDur(3600 + 24 * 60)).toBe("1h 24m");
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
  const el = await mount<JuniorQuicklog>("junior-quicklog", { ctx, day: day(entries) });
  await settle(el);
  return el;
}

const labels = (el: JuniorQuicklog): string[] => $$(el, ".ql .lab").map(text);

describe("junior-quicklog buttons", () => {
  it("shows the resting labels and starts a feed / sleep / diaper", async () => {
    const el = await ql([]);
    expect(labels(el)).toEqual(["Start feeding", "Start sleep", "Wet diaper", "Poopy diaper"]);

    $<HTMLButtonElement>(el, ".ql.feed")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([{ baby_id: "b1", kind: "bottle" }]);

    $<HTMLButtonElement>(el, ".ql.sleep")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add").at(-1)).toEqual({ baby_id: "b1", kind: "sleep" });

    $<HTMLButtonElement>(el, ".ql.wet")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add").at(-1)).toEqual({ baby_id: "b1", kind: "diaper", wet: true, pooped: false });
  });

  it("continues a feed / sleep stopped in the last minute instead of starting a new one", async () => {
    const el = await ql([
      entry({ id: "F", kind: "bottle", end: "2026-12-02T14:59:40+00:00" }), // stopped 20 s ago
      entry({ id: "S", kind: "sleep", end: "2026-12-02T14:59:30+00:00" }),
    ]);
    expect(labels(el)[0]).toBe("Start feeding"); // nothing running — a plain Start label

    $<HTMLButtonElement>(el, ".ql.feed")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update").at(-1)).toEqual({ baby_id: "b1", entry_id: "F", end: null });
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([]); // no new entry

    $<HTMLButtonElement>(el, ".ql.sleep")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update").at(-1)).toEqual({ baby_id: "b1", entry_id: "S", end: null });
  });

  it("each today tile leads with how long ago the last one was", async () => {
    const el = await ql([
      entry({ id: "f", kind: "bottle", end: "2026-12-02T14:35:00+00:00" }), // 25 min ago
      entry({ id: "s", kind: "sleep", end: "2026-12-02T14:20:00+00:00" }), // 40 min ago
      entry({ id: "d", kind: "diaper", wet: true, at: "2026-12-02T13:40:00+00:00" }), // 1h 20m ago
    ]);
    expect($$(el, ".qstat .big b").map(text)).toEqual(["25m", "40m", "1h 20m"]);
    expect($$(el, ".qstat .big .u").map(text)).toEqual(["ago", "ago", "ago"]);
  });

  it("the next line says what is coming: feed/sleep from the forecast, diaper from its interval", async () => {
    const ev = (type: "feed" | "sleep" | "wake", likely: string) => ({ type, likely, earliest: likely, latest: likely });
    ctx = fakeCtx({});
    const d = day(
      [
        entry({ id: "d1", kind: "diaper", wet: true, at: "2026-12-02T14:20:00+00:00" }),
        entry({ id: "d2", kind: "diaper", wet: true, at: "2026-12-02T13:20:00+00:00" }),
        entry({ id: "d3", kind: "diaper", wet: true, at: "2026-12-02T12:20:00+00:00" }),
      ],
      { forecast: { start: "2026-12-02T11:00:00+00:00", end: "2026-12-03T03:00:00+00:00", events: [ev("feed", "2026-12-02T15:40:00+00:00"), ev("sleep", "2026-12-02T16:30:00+00:00")] } },
    );
    const el = await mount<JuniorQuicklog>("junior-quicklog", { ctx, day: d });
    await settle(el);
    expect($$(el, ".qstat .n").map(text)).toEqual(["hungry in ~40m", "sleeps in ~1h 30m", "diaper in ~20m"]);
  });

  it("stops a running feed through the amount sheet (most-common preselected)", async () => {
    const amounts = { "babylog/entries": () => ({ entries: [entry({ amount_ml: 120 }), entry({ amount_ml: 120 }), entry({ amount_ml: 150 })] }) };
    const el = await ql([entry({ id: "F", kind: "bottle", end: null })], amounts);
    expect(labels(el)[0]).toBe("Stop feeding");

    $<HTMLButtonElement>(el, ".ql.feed")!.click();
    await settle(el);
    expect(text($(el, ".sheet h3"))).toBe("How much did he eat?");
    expect(callsOf(ctx, "babylog/entry/update")).toEqual([]); // nothing written until Save/Skip
    expect(text($(el, ".amt .num"))).toContain("120"); // the 30-day mode
    expect($$(el, ".pick").map(text)).toEqual(["120", "150"]);

    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    const upd = callsOf(ctx, "babylog/entry/update")[0];
    expect(upd).toMatchObject({ entry_id: "F", amount_ml: 120 });
    expect(upd.end).toMatch(/^2026-12-02T15:00/);
    expect(upd.at).toBeUndefined(); // started long ago: no backdate
  });

  it("adds the backdate slider when the feed was just started", async () => {
    const el = await ql([entry({ id: "F", kind: "bottle", end: null, at: "2026-12-02T14:59:00+00:00" })]);
    $<HTMLButtonElement>(el, ".ql.feed")!.click();
    await settle(el);
    expect($(el, ".slider input[type=range]")).not.toBeNull();

    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    const upd = callsOf(ctx, "babylog/entry/update")[0];
    expect(upd.end).toMatch(/^2026-12-02T15:00/);
    expect(upd.at).toMatch(/^2026-12-02T14:59/); // ends now, starts a minute back
  });

  it("stops a long-running sleep straight away, no sheet", async () => {
    const el = await ql([entry({ id: "S", kind: "sleep", end: null, at: "2026-12-02T13:36:00+00:00" })]);
    expect(labels(el)[1]).toBe("Stop sleep");
    $<HTMLButtonElement>(el, ".ql.sleep")!.click();
    await settle(el);
    expect($(el, ".sheet")).toBeNull();
    expect(callsOf(ctx, "babylog/entry/update")[0]).toMatchObject({ entry_id: "S" });
  });

  it("clears / adds to a recent diaper, with a toast to undo a clear", async () => {
    const el = await ql([entry({ id: "D", kind: "diaper", wet: true, pooped: false, at: "2026-12-02T14:56:00+00:00" })]);
    expect(labels(el).slice(2)).toEqual(["Clear wet", "Add poopy"]);

    // Add poopy to the same diaper.
    $<HTMLButtonElement>(el, ".ql.poopy")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update").at(-1)).toEqual({ baby_id: "b1", entry_id: "D", pooped: true });

    // Clear wet: a wet-only diaper is deleted, and a toast offers undo.
    $<HTMLButtonElement>(el, ".ql.wet")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/delete").at(-1)).toEqual({ baby_id: "b1", entry_id: "D" });
    expect(text($(el, ".toast"))).toContain("Cleared wet diaper");

    $<HTMLButtonElement>(el, ".toast button")!.click(); // Undo re-adds the diaper
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add").at(-1)).toMatchObject({ kind: "diaper", wet: true, pooped: false });
  });

  it("finds an overnight sleep (asleep, but not in today's entries) and stops it", async () => {
    const overnight = entry({ id: "N", kind: "sleep", end: null, at: "2026-12-01T20:00:00+00:00", date: "2026-12-01" });
    ctx = fakeCtx({
      "babylog/entry/update": () => ({}),
      "babylog/entries": () => ({ entries: [overnight] }),
    });
    const el = await mount<JuniorQuicklog>("junior-quicklog", {
      ctx,
      day: day([], { forecast: { start: "2026-12-02T00:00:00+00:00", end: "2026-12-02T07:00:00+00:00", asleep: true, events: [] } }),
    });
    await settle(el);
    expect(labels(el)[1]).toBe("Stop sleep");
    expect(callsOf(ctx, "babylog/entries")).toEqual([{ baby_id: "b1", kinds: ["sleep"], limit: 5 }]);

    $<HTMLButtonElement>(el, ".ql.sleep")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")[0]).toMatchObject({ entry_id: "N" });
  });

  it("closing the sheet writes nothing", async () => {
    const el = await ql([entry({ id: "F", kind: "bottle", end: null })]);
    $<HTMLButtonElement>(el, ".ql.feed")!.click();
    await settle(el);
    $<HTMLElement>(el, ".scrim")!.click();
    await settle(el);
    expect($(el, ".sheet")).toBeNull();
    expect(callsOf(ctx, "babylog/entry/update")).toEqual([]);
  });
});
