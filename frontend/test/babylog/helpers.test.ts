// The panel's pure helpers: formatting, routes, the entry form's durations and payloads, the
// statistics' metric chips and the rhythm strips' night split.

import { afterEach, describe, expect, it, vi } from "vitest";

import { hm, niceMax, setTimeZone, today } from "../../src/babylog/common.js";
import { addMinutes, durationText, type EntryForm, local, minutesBetween, parseDuration, payload } from "../../src/babylog/journal.js";
import { hmm, sleepParts } from "../../src/babylog/rhythm-tab.js";
import { toggleMetric } from "../../src/babylog/statistics-tab.js";
import { panelPath, parseRoute, slugify, withSlugs } from "../../src/junior-panel.js";

afterEach(() => {
  vi.useRealTimers();
  setTimeZone(undefined);
});

describe("formatting", () => {
  it.each([
    [null, "–"],
    [45, "45m"],
    [60, "1h 00m"],
    [125.4, "2h 05m"],
  ])("hm(%s) is %s", (min, out) => expect(hm(min)).toBe(out));

  it.each([
    [0, 1],
    [7, 8],
    [1170, 1500],
    [2001, 2500],
  ])("niceMax(%s) is %s", (v, out) => expect(niceMax(v)).toBe(out));

  it.each([
    [0, "0:00"],
    [1042, "17:22"],
  ])("hmm(%s) is %s", (v, out) => expect(hmm(v)).toBe(out));

  it("today is Home Assistant's, not the browser's", () => {
    vi.useFakeTimers({ now: new Date("2026-12-02T23:30:00Z") });
    setTimeZone("Europe/Ljubljana");
    expect(today()).toBe("2026-12-03");
    setTimeZone("America/New_York");
    expect(today()).toBe("2026-12-02");
  });
});

describe("routes", () => {
  const babies = withSlugs([
    { id: "a", name: "Léon Novak", first_day: null },
    { id: "b", name: "Léon Novak", first_day: null },
    { id: "c", name: "!!", first_day: null },
  ]);

  it("slugs are unique and plain", () => {
    expect(slugify("Léon Novak")).toBe("leon-novak");
    expect(babies.map((b) => b.slug)).toEqual(["leon-novak", "leon-novak-2", "baby"]);
  });

  it.each([
    ["", { key: null, babyId: null, tab: null, date: null }],
    ["/leon-novak-2/day/2026-11-03", { key: "leon-novak-2", babyId: "b", tab: "day", date: "2026-11-03" }],
    ["/a/rhythm", { key: "a", babyId: "a", tab: "rhythm", date: null }],
    ["/leon-novak/nope/2026-1-3", { key: "leon-novak", babyId: "a", tab: null, date: null }],
    ["/someone/day", { key: "someone", babyId: null, tab: "day", date: null }],
  ])("parseRoute(%s)", (path, want) => {
    const { baby: _b, ...got } = parseRoute(path, babies);
    expect(got).toEqual(want);
  });

  it("builds paths from the slug", () => {
    expect(panelPath(babies[1], "day", "2026-11-03")).toBe("leon-novak-2/day/2026-11-03");
    expect(panelPath(babies[0], "statistics")).toBe("leon-novak/statistics");
  });
});

describe("entry form", () => {
  it.each([
    ["", null],
    ["80", 80],
    ["1:20", 80],
    ["1h 20m", 80],
    ["1,5h", 90],
    ["20 min", 20],
    ["soon", null],
  ])("parseDuration(%s) is %s", (t, min) => expect(parseDuration(t)).toBe(min));

  it("keeps durations and ends in step", () => {
    expect(durationText(null)).toBe("");
    expect(durationText(65)).toBe("1h 05m");
    expect(minutesBetween("2026-12-02T23:30", "2026-12-03T00:50")).toBe(80);
    expect(addMinutes("2026-12-02T23:30", 80)).toBe("2026-12-03T00:50");
  });

  it("shows an instant in Home Assistant's zone", () => {
    expect(local("2026-12-02T23:30:00Z", "Europe/Ljubljana")).toBe("2026-12-03T00:30");
  });

  const form = (over: Partial<EntryForm>): EntryForm => ({
    mode: "add", kind: "comment", at: "2026-12-02T10:00", end: "", dur: "", text: "", wet: true, pooped: false, left: false, right: false,
    amount: "", saving: false, error: null, ...over,
  });

  it.each([
    [{ kind: "comment", text: " hi " }, { at: "2026-12-02T10:00", text: " hi " }],
    [{ kind: "sleep", end: "2026-12-02T11:00", text: " " }, { at: "2026-12-02T10:00", end: "2026-12-02T11:00", text: null }],
    [{ kind: "bottle", amount: "120" }, { at: "2026-12-02T10:00", end: null, text: null, amount_ml: 120 }],
    [{ kind: "bottle", amount: "" }, { at: "2026-12-02T10:00", end: null, text: null, amount_ml: null }],
    [{ kind: "feeding", left: true }, { at: "2026-12-02T10:00", end: null, text: null, left_breast: true, right_breast: false }],
    [{ kind: "diaper", pooped: true }, { at: "2026-12-02T10:00", text: null, wet: true, pooped: true }],
  ] as const)("payload of %o", (over, want) => expect(payload(form(over as Partial<EntryForm>))).toEqual(want));
});

describe("statistics chips", () => {
  it.each([
    [["milk"], "feeds", ["feeds"]], // another unit: switches
    [["feeds"], "wet", ["feeds", "wet"]], // same unit: adds, in the chips' order
    [["wet"], "feeds", ["feeds", "wet"]],
    [["feeds", "wet"], "feeds", ["wet"]], // takes away
    [["feeds"], "feeds", ["feeds"]], // the last one stays
  ])("%o + %s is %o", (shown, id, want) => expect(toggleMetric(shown, id)).toEqual(want));
});

describe("rhythm", () => {
  it("splits a sleep at the night's end and start", () => {
    // night 19:00–07:00
    expect(sleepParts(360, 540, 1140, 420)).toEqual([
      [360, 420, true],
      [420, 540, false],
    ]);
    expect(sleepParts(600, 700, 1140, 420)).toEqual([[600, 700, false]]);
    expect(sleepParts(1100, 1300, 1140, 420)).toEqual([
      [1100, 1140, false],
      [1140, 1300, true],
    ]);
  });
});
