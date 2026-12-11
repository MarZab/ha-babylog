// The tabs (src/babylog/*-tab.ts): what they load and show, and where they go.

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
  it("loads the day and shows the tiles, the timeline and the journal", async () => {
    const el = await tab("junior-day-tab", { "babylog/day": () => structuredClone(DAY) });
    expect(callsOf(ctx, "babylog/day")).toEqual([{ baby_id: "b1", date: "2026-12-02" }]);
    // The stat tiles are the side-column <junior-stats>; Quick log's buttons are <junior-quicklog>
    // in the main column, above the Journal (today only). Both are wired with the day.
    const stats = $<HTMLElement & { day: unknown }>(el, "junior-stats")!;
    expect(stats).not.toBeNull();
    expect(stats.day).toBeTruthy();
    const ql = $<HTMLElement & { day: unknown }>(el, "junior-quicklog")!;
    expect(ql).not.toBeNull();
    expect(ql.day).toBeTruthy();
    expect(text($(el, ".dtext b"))).toBe("Today · Wednesday");
    expect($(el, "svg.chart .now")).not.toBeNull();
    expect($$(el, "svg.chart g.seg title").map(text)).toEqual(["Sleep 00:00–05:40 (5h 40m)", "Breast 06:40–07:00 (20m)"]);
    expect(text($(el, "svg.chart .sideletter"))).toBe("L");
    const journal = $<HTMLElement & { entries: unknown[] }>(el, "junior-journal")!;
    expect(journal.entries).toHaveLength(1);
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
    expect(rows.map((r) => r.classList.contains("weektop"))).toEqual([true, true]);
    expect(rows[1].dataset.week).toBe("Week 48 · Nov 23 – Nov 29");
    expect(text(rows[0].querySelector(".tot"))).toBe("270mL 5:40 2 2 0");
    expect(text(rows[1].querySelector(".notes"))).toBe("10:00 Bath");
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
    expect(text($(el, ".filter.on"))).toBe("Notes & photos");
    expect(text($(el, ".end"))).toBe("The start of the log");
    $<HTMLElement>(el, '.filter[data-filter="all"]')!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entries")[1]).toEqual({ baby_id: "b1", limit: 50 });
    $<HTMLElement>(el, '.filter[data-filter="journal"]')!.click(); // back, for other tests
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
    expect($$(el, "path.bar")).toHaveLength(2);
    // Feeds: another unit, so the chart switches to it.
    $<HTMLElement>(el, '.chip[data-v="feeds"]')!.click();
    await el.updateComplete;
    expect(STATE.metrics).toEqual(["feeds"]);
    expect(text($(el, ".what"))).toBe("Per day");
    $<HTMLElement>(el, ".open-day")!.click();
    expect(ctx.open).toHaveBeenCalledWith("day", "2026-12-02");
    STATE.metrics = ["milk"];
  });
});
