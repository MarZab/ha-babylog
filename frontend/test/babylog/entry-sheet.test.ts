// <junior-entry-sheet> (src/babylog/entry-sheet.ts): the one editor for every kind of entry.
// Its pure helpers, and the writes add / edit / quick-stop / delete make through babylog/entry/*.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setTimeZone } from "../../src/babylog/common.js";
import "../../src/babylog/entry-sheet.js";
import { datePart, type JuniorEntrySheet, median, roundStep, timePart, withDate } from "../../src/babylog/entry-sheet.js";
import type { EntryRequest } from "../../src/babylog/entry-open.js";
import type { Entry } from "../../src/babylog/types.js";
import { mount, settle } from "../kit/fake-hass.js";
import { $, $$, callsOf, fakeCtx, text, type TestCtx } from "./ctx.js";

const NOW = new Date("2026-12-02T15:00:00Z");

// MARK: pure helpers

describe("entry-sheet helpers", () => {
  it("splits and recombines a datetime-local value", () => {
    expect(timePart("2026-12-02T18:05")).toBe("18:05");
    expect(datePart("2026-12-02T18:05")).toBe("2026-12-02");
    expect(withDate("2026-12-02T18:05", "2026-12-10")).toBe("2026-12-10T18:05");
    expect(withDate("2026-12-02", "2026-12-10")).toBe("2026-12-10T12:00"); // no time: noon
  });

  it("takes a median and rounds to a step", () => {
    expect(median([])).toBeNull();
    expect(median([15])).toBe(15);
    expect(median([10, 20, 30])).toBe(20);
    expect(median([10, 20, 30, 40])).toBe(25); // mean of the middle two
    expect(roundStep(13)).toBe(15);
    expect(roundStep(12)).toBe(10);
    expect(roundStep(-4)).toBe(0);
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

async function sheet(req: EntryRequest, handlers: Record<string, (m: Record<string, unknown>) => unknown> = {}): Promise<JuniorEntrySheet> {
  ctx = fakeCtx({
    "babylog/entry/add": () => ({}),
    "babylog/entry/update": () => ({}),
    "babylog/entry/delete": () => ({ removed: 1 }),
    "babylog/entries": () => ({ entries: [] }),
    ...handlers,
  });
  const el = await mount<JuniorEntrySheet>("junior-entry-sheet", { ctx });
  el.open(req);
  await settle(el);
  return el;
}

const BOTTLES = {
  "babylog/entries": () => ({
    entries: [
      { id: "a", kind: "bottle", amount_ml: 120, at: "2026-12-01T10:00:00+00:00", end: "2026-12-01T10:15:00+00:00", date: "2026-12-01" },
      { id: "b", kind: "bottle", amount_ml: 120, at: "2026-12-01T13:00:00+00:00", end: "2026-12-01T13:15:00+00:00", date: "2026-12-01" },
      { id: "c", kind: "bottle", amount_ml: 150, at: "2026-12-01T16:00:00+00:00", end: "2026-12-01T16:15:00+00:00", date: "2026-12-01" },
    ] as Entry[],
  }),
};

describe("junior-entry-sheet", () => {
  it("adds a bottle: the common amount and a median duration, no write until Save", async () => {
    const el = await sheet({ kind: "bottle", mode: "add", day: "2026-12-02" }, BOTTLES);
    expect(text($(el, ".shead h3"))).toContain("New bottle");
    expect(text($(el, ".num"))).toContain("120"); // the 30-day mode
    expect($$(el, ".pick").map(text)).toEqual(["120", "150"]); // first-tap picks, low to high
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([]); // nothing until Save

    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    const add = callsOf(ctx, "babylog/entry/add")[0];
    expect(add).toMatchObject({ kind: "bottle", amount_ml: 120, text: null });
    expect(add.at).toBe("2026-12-02T15:00"); // today → now
    expect(add.end).toBe("2026-12-02T15:15"); // start + the 15-min median
  });

  it("picks an amount, hiding the usual-amounts once set", async () => {
    const el = await sheet({ kind: "bottle", mode: "add", day: "2026-12-02" }, BOTTLES);
    $$<HTMLButtonElement>(el, ".pick")[1]!.click(); // 150
    await settle(el);
    expect(text($(el, ".num"))).toContain("150");
    expect($$(el, ".pick")).toHaveLength(0); // the picks are gone once a value is chosen
  });

  it("edits a sleep, saving its start and end back", async () => {
    const entry: Entry = { id: "s1", kind: "sleep", at: "2026-12-02T12:00:00+00:00", end: "2026-12-02T13:30:00+00:00", date: "2026-12-02" };
    const el = await sheet({ kind: "sleep", mode: "edit", entry });
    expect(text($(el, ".shead h3")).toLowerCase()).toContain("edit");
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")).toEqual([
      { baby_id: "b1", entry_id: "s1", at: "2026-12-02T12:00", end: "2026-12-02T13:30", text: null },
    ]);
  });

  it("clears the end of a running session (the × beside the toggle)", async () => {
    const entry: Entry = { id: "s1", kind: "sleep", at: "2026-12-02T12:00:00+00:00", end: "2026-12-02T13:30:00+00:00", date: "2026-12-02" };
    const el = await sheet({ kind: "sleep", mode: "edit", entry });
    $<HTMLButtonElement>(el, ".endtoggle")!.click(); // end set → clear it (still running)
    await settle(el);
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")[0]).toMatchObject({ entry_id: "s1", end: null });
  });

  it("stops a running feed (quick): one Save, end seeded to now", async () => {
    const entry: Entry = { id: "F", kind: "bottle", at: "2026-12-02T14:00:00+00:00", end: null, date: "2026-12-02" };
    const el = await sheet({ kind: "bottle", mode: "edit", entry, quick: true, endNow: true, title: "How much did he eat?" });
    expect(text($(el, ".shead h3"))).toBe("How much did he eat?");
    expect(text($(el, ".save"))).toContain("Save feed");
    expect($(el, ".acts ha-button[appearance='outlined']")).toBeNull(); // no Cancel on a quick feed

    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    const upd = callsOf(ctx, "babylog/entry/update")[0];
    expect(upd).toMatchObject({ entry_id: "F" });
    expect(upd.at).toBe("2026-12-02T14:00");
    expect(upd.end).toBe("2026-12-02T15:00"); // ends now
  });

  it("deletes an entry after a confirm, with a toast to undo", async () => {
    const entry: Entry = { id: "d1", kind: "diaper", at: "2026-12-02T09:00:00+00:00", wet: true, pooped: false, date: "2026-12-02" };
    const el = await sheet({ kind: "diaper", mode: "edit", entry });

    $<HTMLButtonElement>(el, ".trash")!.click(); // ask first
    await el.updateComplete;
    expect($(el, ".confirm")).not.toBeNull();

    $<HTMLButtonElement>(el, ".confirm .danger")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/delete")).toEqual([{ baby_id: "b1", entry_id: "d1" }]);
    expect(text($(el, ".toast"))).toContain("deleted");

    $<HTMLButtonElement>(el, ".toast button")!.click(); // Undo re-adds it
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add").at(-1)).toMatchObject({ kind: "diaper", wet: true, pooped: false });
  });

  it("closing the scrim writes nothing", async () => {
    const el = await sheet({ kind: "sleep", mode: "add", day: "2026-12-02" });
    $<HTMLElement>(el, ".scrim")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([]);
  });
});
