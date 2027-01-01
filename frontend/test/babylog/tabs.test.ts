// The tabs (src/babylog/*-tab.ts): what they load and show, and where they go.

import type { LitElement } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setTimeZone } from "../../src/babylog/common.js";
import "../../src/babylog/day-tab.js";
import "../../src/babylog/journal-tab.js";
import "../../src/babylog/rhythm-tab.js";
import "../../src/babylog/statistics-tab.js";
import { STATE } from "../../src/babylog/statistics-tab.js";
import type { Bucket, DayData, DayStats } from "../../src/babylog/types.js";
import type { JuniorTab } from "../../src/babylog/common.js";
import { mount, settle } from "../kit/fake-hass.js";
import { $, $$, callsOf, fakeCtx, text, type TestCtx } from "./ctx.js";

const NOW = new Date("2026-12-02T15:00:00Z"); // a Wednesday

const stats = (over: Partial<DayStats> = {}): DayStats => ({
  date: "2026-12-02", segments: [], events: [], sleep_min: 340, night_sleep_min: 340, day_sleep_min: 0,
  diapers: 2, wet: 2, poopy: 0, feeds: 2, milk_ml: 270, ...over,
});

const DAY: DayData = {
  date: "2026-12-02",
  today: true,
  first_day: "2026-11-20",
  summary: { milk_ml: 270, feeds: 2, bottles: 2, milk_pct: 21, sleep_pct: 34 },
  day: stats({
    segments: [
      { kind: "sleep", start: 0, end: 340 },
      { kind: "feed", type: "left", start: 400, end: 420 },
    ],
    events: [{ kind: "diaper", minute: 200, wet: true, pooped: false }],
  }),
  night: { start: "19:00", end: "07:00" },
  entries: [{ id: "n1", kind: "comment", at: "2026-12-02T07:00:00+00:00", date: "2026-12-02", text: "Bath" }],
  now: NOW.toISOString(),
  prediction: null,
  forecast: {
    start: "2026-12-02T00:00:00+00:00",
    end: "2026-12-03T07:00:00+00:00",
    events: [{ type: "feed", likely: "2026-12-02T16:00:00+00:00", earliest: "2026-12-02T15:30:00+00:00", latest: "2026-12-02T16:30:00+00:00", basis: "usual" }],
  },
};

let ctx: TestCtx;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  setTimeZone("UTC");
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

async function tab<T extends JuniorTab>(tag: string, handlers: Record<string, (msg: Record<string, unknown>) => unknown>, over = {}): Promise<T> {
  ctx = fakeCtx(handlers, over);
  const el = await mount<T>(tag, { ctx });
  await settle(el);
  return el;
}

describe("junior-day-tab", () => {
  it("loads the day and shows the rows, the timeline and the journal", async () => {
    const el = await tab("junior-day-tab", { "babylog/day": () => structuredClone(DAY) });
    expect(callsOf(ctx, "babylog/day")).toEqual([{ baby_id: "b1", date: "2026-12-02" }]);
    const stats = $<HTMLElement & { day: unknown }>(el, "junior-stats")!;
    expect(stats).not.toBeNull();
    expect(stats.day).toBeTruthy();
    expect(text($(el, ".datebtn b"))).toBe("Today");
    expect(text($(el, ".datebtn small"))).toBe("Wednesday, December 2");
    expect($(el, "svg.chart .now")).not.toBeNull();
    expect($$(el, "svg.chart g.seg title").map(text)).toEqual(["Sleep 00:00–05:40 (5h 40m)", "Breast 06:40–07:00 (20m)"]);
    expect(text($(el, "svg.chart .sideletter"))).toBe("L");
    const journal = $<HTMLElement & { entries: unknown[] }>(el, "junior-journal")!;
    expect(journal.entries).toHaveLength(1);
  });

  it("passes the Large text setting to its parts", async () => {
    const parts = ["junior-stats", "junior-journal", "junior-entry-sheet"];
    const el = await tab("junior-day-tab", { "babylog/day": () => structuredClone(DAY) });
    const large = () => [el, ...parts.map((p) => $(el, p)!)].map((e) => e.hasAttribute("large-text"));
    expect(large()).toEqual([true, true, true, true]); // on unless switched off
    el.ctx = { ...ctx, baby: { ...ctx.baby!, settings: { large_text: false } } };
    await settle(el);
    expect(large()).toEqual([false, false, false, false]);
  });

  it("asks what to add from the Journal's Add, for the day shown", async () => {
    const el = await tab("junior-day-tab", { "babylog/day": () => ({ ...structuredClone(DAY), date: "2026-12-01", today: false }) }, { date: "2026-12-01" });
    $<HTMLElement>(el, ".add")!.click();
    const sheet = $<LitElement>(el, "junior-entry-sheet")!;
    await settle(sheet);
    expect($$(sheet, ".kind").map(text)).toEqual(["Note or photos", "Bottle", "Breast", "Sleep", "Diaper"]);
    expect(text($(sheet, ".ssub"))).toBe("Tuesday, December 1");
  });

  it("moves between days in the week strip, not past today or before the log", async () => {
    const el = await tab("junior-day-tab", { "babylog/day": () => structuredClone(DAY) });
    const week = $$<HTMLButtonElement>(el, ".wd");
    expect(week.map((b) => b.dataset.date)).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(week.map((b) => b.disabled)).toEqual([false, false, false, true, true, true, true]);
    week[0].click();
    expect(ctx.open).toHaveBeenCalledWith("day", "2026-11-30");
    $<HTMLElement>(el, ".prev-day")!.click();
    expect(ctx.open).toHaveBeenLastCalledWith("day", "2026-12-01");
    expect($<HTMLElement & { disabled: boolean }>(el, ".next-day")!.disabled).toBe(true);
  });

  it("picks a day in the month picker", async () => {
    const el = await tab("junior-day-tab", { "babylog/day": () => structuredClone(DAY) });
    $<HTMLElement>(el, ".datebtn")!.click();
    await el.updateComplete;
    expect(text($(el, ".phead b"))).toBe("December 2026");
    const days = $$<HTMLButtonElement>(el, ".pd");
    expect(days).toHaveLength(31);
    expect(days[1].classList.contains("on")).toBe(true);
    days[0].click();
    expect(ctx.open).toHaveBeenCalledWith("day", "2026-12-01");
    await el.updateComplete;
    expect($(el, ".picker")).toBeNull();
  });

  it("reloads when its journal changed", async () => {
    const el = await tab("junior-day-tab", { "babylog/day": () => structuredClone(DAY) });
    $(el, "junior-journal")!.dispatchEvent(new CustomEvent("journal-changed", { bubbles: true, composed: true }));
    await settle(el);
    expect(callsOf(ctx, "babylog/day")).toHaveLength(2);
  });

  it("shows nothing of the baby before while another one loads", async () => {
    const el = await tab("junior-day-tab", { "babylog/day": () => structuredClone(DAY) });
    expect($(el, "junior-stats")).not.toBeNull();
    el.ctx = { ...ctx, babyId: "b2", ws: () => new Promise(() => {}) } as TestCtx;
    await settle(el);
    expect($(el, "junior-stats")).toBeNull(); // its buttons would write to the first one
  });

  it("says when the day could not be loaded", async () => {
    const el = await tab("junior-day-tab", {
      "babylog/day": () => {
        throw { code: "not_found", message: "No such baby" };
      },
    });
    expect(text($(el, ".msg"))).toBe("Couldn't load the day: No such baby");
  });
});

describe("junior-rhythm-tab", () => {
  it("lists the days newest first, in weeks, with their totals", async () => {
    const days = [stats(), stats({ date: "2026-11-29", milk_ml: 0, feeds: 0, events: [{ kind: "comment", minute: 600, comment: "Bath" }] })];
    const el = await tab("junior-rhythm-tab", { "babylog/days": () => ({ days, next: null, first_day: "2026-11-29", night: { start: "19:00", end: "07:00" } }) });
    expect(callsOf(ctx, "babylog/days")).toEqual([{ baby_id: "b1", limit: 14 }]);
    const rows = $$(el, ".row");
    expect(rows.map((r) => text(r.querySelector(".date")))).toEqual(["TodayDec 2", "SunNov 29"]);
    expect($$(el, ".week").map(text)).toEqual(["Week 49Nov 30 – Dec 6", "Week 48Nov 23 – Nov 29"]);
    expect(text(rows[0].querySelector(".tot"))).toBe("270 mL 2 5h 40m 2 0");
    expect(text(rows[1].querySelector(".notes"))).toBe("Bath");
    expect(text($(el, ".foot"))).toBe("The log starts on Sunday, November 29, 2026.");
    rows[1].click();
    expect(ctx.open).toHaveBeenCalledWith("day", "2026-11-29");
  });

  it("says when nothing is logged", async () => {
    const el = await tab("junior-rhythm-tab", { "babylog/days": () => ({ days: [], next: null, first_day: null }) });
    expect(text($(el, ".msg"))).toBe("Nothing logged yet: sync from the Junior app first.");
  });
});

describe("junior-journal-tab", () => {
  it("pages entries, notes and photos first; a filter reloads", async () => {
    const entries = [{ id: "n1", kind: "comment", at: "2026-12-02T07:00:00+00:00", date: "2026-12-02", text: "Bath" }];
    const el = await tab("junior-journal-tab", { "babylog/entries": () => ({ entries, next: null }) });
    expect(callsOf(ctx, "babylog/entries")).toEqual([{ baby_id: "b1", limit: 50, kinds: ["comment", "photo"] }]);
    expect(text($(el, ".chip.on"))).toBe("Notes, photos");
    expect(text($(el, ".end"))).toBe("The start of the log");
    $<HTMLElement>(el, '.chip[data-filter="all"]')!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entries")[1]).toEqual({ baby_id: "b1", limit: 50 });
    $<HTMLElement>(el, '.chip[data-filter="journal"]')!.click(); // back, for other tests
    await settle(el);
  });
});

describe("junior-statistics-tab", () => {
  const bucket = (start: string, over: Partial<Bucket> = {}): Bucket => ({
    start, end: start === "2026-12-02" ? "2026-12-03" : `2026-12-0${Number(start.slice(9)) + 1}`, days: 1, logged_days: 1,
    milk_ml: 1000, feeds: 10, bottles: 8, breast_feeds: 2, sleep_min: 900, night_sleep_min: 600, day_sleep_min: 300,
    longest_sleep_min: 240, wet: 8, poopy: 3, diapers: 11, ...over,
  });

  it("charts milk per day and shows the newest day's numbers", async () => {
    STATE.period = "day";
    STATE.metrics = ["milk"];
    const buckets = [bucket("2026-12-01"), bucket("2026-12-02", { milk_ml: 270 })];
    const el = await tab("junior-statistics-tab", { "babylog/statistics": () => ({ period: "day", buckets, next: null, first_day: "2026-12-01" }) });
    expect(callsOf(ctx, "babylog/statistics")[0]).toMatchObject({ baby_id: "b1", period: "day" });
    expect(text($(el, ".dtitle"))).toBe("Wed, Dec 2, 2026");
    expect(text($(el, ".dsub"))).toBe("In progress: counted up to now");
    expect(text($(el, '.dv[data-m="milk"] .dn'))).toBe("270 mL");
    expect(text($(el, ".big"))).toBe("270 mL");
    expect($$(el, "path.bar")).toHaveLength(2);
    expect($$(el, "path.bar.on")).toHaveLength(1);
    expect(text($(el, '.dv[data-m="sleep"]'))).toBe("Sleepnight 10h 00mnaps 5h 00m, longest 4h 00m 15h 00m");
    // Feeds: another unit, so the chart switches to it.
    $<HTMLElement>(el, '.chip[data-v="feeds"]')!.click();
    await el.updateComplete;
    expect(STATE.metrics).toEqual(["feeds"]);
    expect(text($(el, ".big"))).toBe("10");
    $<HTMLElement>(el, ".open-day")!.click();
    expect(ctx.open).toHaveBeenCalledWith("day", "2026-12-02");
    STATE.metrics = ["milk"];
  });

  it("averages the complete days, and shows several metrics side by side", async () => {
    const buckets = [bucket("2026-11-30", { end: "2026-12-01", milk_ml: 600, wet: 4 }), bucket("2026-12-01"), bucket("2026-12-02", { milk_ml: 270, wet: 2 })];
    const el = await tab("junior-statistics-tab", { "babylog/statistics": () => ({ period: "day", buckets, next: null, first_day: "2026-11-30" }) });
    expect(text($(el, ".avgbox"))).toBe("average800 mL"); // not today, still running
    for (const m of ["wet", "poopy"]) $<HTMLElement>(el, `.chip[data-v="${m}"]`)!.click();
    await el.updateComplete;
    expect($$(el, ".big").map(text)).toEqual(["2 wet", "3 poopy"]);
    expect($(el, ".avgbox")).toBeNull();
    STATE.metrics = ["milk"];
  });

  it("reads a week per day or in total", async () => {
    STATE.period = "week";
    const week = { start: "2026-11-23", end: "2026-11-30", days: 7, logged_days: 5, milk_ml: 5000 };
    const el = await tab("junior-statistics-tab", { "babylog/statistics": () => ({ period: "week", buckets: [bucket("2026-11-23", week)], next: null, first_day: "2026-11-20" }) });
    expect(text($(el, ".big"))).toBe("1,000 mL");
    expect(text($(el, ".headline .dsub"))).toBe("Per logged day");
    expect(text($(el, '.dv[data-m="milk"]'))).toBe("Milk5,000 mL in total 1,000 mL");
    expect(text($(el, '.dv[data-m="feeds"]'))).toBe("Feeds1.6 bottles, 0.4 breast10 in total 2");
    $<HTMLElement>(el, '[data-v="total"]')!.click();
    await el.updateComplete;
    expect(text($(el, ".big"))).toBe("5,000 mL");
    $<HTMLElement>(el, '[data-v="avg"]')!.click();
    STATE.period = "day";
  });
});
