// <junior-stats>: the Day tab's three rows (how long ago, what's next, the totals), from one day's
// babylog/day. Their buttons: quicklog.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setTimeZone } from "../../src/babylog/common.js";
import "../../src/babylog/stats.js";
import type { JuniorStats } from "../../src/babylog/stats.js";
import type { DayData, Entry } from "../../src/babylog/types.js";
import { mount, settle } from "../kit/fake-hass.js";
import { $$, text } from "./ctx.js";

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

const stats = async (d: DayData): Promise<JuniorStats> => {
  const el = await mount<JuniorStats>("junior-stats", { day: d });
  await settle(el);
  return el;
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  setTimeZone("UTC");
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("junior-stats", () => {
  it("each row of today leads with how long ago the last one was", async () => {
    const el = await stats(day([
      entry({ id: "f", kind: "bottle", end: "2026-12-02T14:35:00+00:00" }), // 25 min ago
      entry({ id: "s", kind: "sleep", end: "2026-12-02T14:20:00+00:00" }), // 40 min ago
      entry({ id: "d", kind: "diaper", wet: true, at: "2026-12-02T13:40:00+00:00" }), // 1h 20m ago
    ]));
    expect($$(el, ".row .big").map(text)).toEqual(["0h 25m", "0h 40m", "1h 20m"]);
  });

  it("just after midnight the rows still count from yesterday's last entries", async () => {
    const el = await stats(day([], { last: [
      entry({ id: "f", at: "2026-12-01T22:00:00+00:00", end: "2026-12-01T22:20:00+00:00" }),
      entry({ id: "s", kind: "sleep", at: "2026-12-01T20:00:00+00:00", end: "2026-12-01T21:55:00+00:00" }),
      entry({ id: "d", kind: "diaper", at: "2026-12-01T22:30:00+00:00" }),
    ] }));
    expect($$(el, ".row .big").map(text)).toEqual(["16h 40m", "17h 05m", "16h 30m"]);
  });

  it("a running feed or sleep shows how long it has lasted, also from before midnight", async () => {
    const el = await stats(day([entry({ id: "f", at: "2026-12-02T14:48:00+00:00", end: null })], {
      last: [entry({ id: "s", kind: "sleep", at: "2026-12-01T23:00:00+00:00", end: null })],
    }));
    expect($$(el, ".row .k").map(text)).toEqual(["Feeding", "Asleep", "Diaper"]);
    expect($$(el, ".row .big").map(text)).toEqual(["0h 12m", "16h 00m", "–"]);
  });

  it("the Fed row carries the milk and the number of feeds", async () => {
    const el = await stats(day([]));
    expect(text($$(el, ".row .sub")[0]!)).toBe("420 mL5 feeds");
  });

  it("the next line says what is coming: feed/sleep from the forecast, diaper from its interval", async () => {
    const ev = (type: "feed" | "sleep" | "wake", likely: string) => ({ type, likely, earliest: likely, latest: likely });
    const el = await stats(day(
      [
        entry({ id: "d1", kind: "diaper", wet: true, at: "2026-12-02T14:20:00+00:00" }),
        entry({ id: "d2", kind: "diaper", wet: true, at: "2026-12-02T13:20:00+00:00" }),
        entry({ id: "d3", kind: "diaper", wet: true, at: "2026-12-02T12:20:00+00:00" }),
      ],
      { forecast: { start: "2026-12-02T11:00:00+00:00", end: "2026-12-03T03:00:00+00:00", events: [ev("feed", "2026-12-02T15:40:00+00:00"), ev("sleep", "2026-12-02T16:30:00+00:00")] } },
    ));
    expect($$(el, ".row .n").map(text)).toEqual(["hungry in ~40m", "sleeps in ~1h 30m", "diaper in ~20m"]);
  });

  it("a past day shows the totals, with no next line and no buttons", async () => {
    const el = await stats(day([], { today: false }));
    expect($$(el, ".row .big").map(text)).toEqual(["420 mL", "9h 10m", "6"]);
    expect($$(el, ".row .n, .act")).toHaveLength(0);
  });
});
