// <junior-entry-sheet> (src/babylog/entry-sheet.ts): the one editor for every kind of entry.
// Its pure helpers, and the writes add / edit / quick-stop / delete make through babylog/entry/*.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setTimeZone } from "../../src/babylog/common.js";
import "../../src/babylog/entry-sheet.js";
import { datePart, type JuniorEntrySheet, median, parseClock, roundStep, timePart, withDate, withTime } from "../../src/babylog/entry-sheet.js";
import type { EntryRequest } from "../../src/babylog/entry-open.js";
import type { Entry } from "../../src/babylog/types.js";
import { mount, settle } from "../kit/fake-hass.js";
import { $, $$, callsOf, fakeCtx, text, toast, type TestCtx } from "./ctx.js";

const NOW = new Date("2026-12-02T15:00:00Z");

// MARK: pure helpers

describe("entry-sheet helpers", () => {
  it("splits and recombines a datetime-local value", () => {
    expect(timePart("2026-12-02T18:05")).toBe("18:05");
    expect(datePart("2026-12-02T18:05")).toBe("2026-12-02");
    expect(withDate("2026-12-02T18:05", "2026-12-10")).toBe("2026-12-10T18:05");
    expect(withDate("2026-12-02", "2026-12-10")).toBe("2026-12-10T12:00"); // no time: noon
    expect(withTime("2026-12-02T18:05", "07:40")).toBe("2026-12-02T07:40");
  });

  it("reads a typed clock time", () => {
    expect(["7:05", "07:05", "7.05", "705", "0705", " 13:30 ", "1330", "7", "23:59"].map(parseClock)).toEqual(
      ["07:05", "07:05", "07:05", "07:05", "07:05", "13:30", "13:30", "07:00", "23:59"],
    );
    expect(["", "24:00", "7:60", "abc", "12345", "1:5"].map(parseClock)).toEqual([null, null, null, null, null, null]);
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

/** Press a drag field and let go, moving `dy` px up on the way (0: a tap). */
function press(target: HTMLElement, dy = 0): void {
  target.setPointerCapture = () => undefined; // happy-dom has no pointer capture
  target.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientY: 100 }));
  if (dy) target.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientY: 100 - dy }));
  target.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientY: 100 - dy }));
}
const spin = (el: JuniorEntrySheet, label: string): HTMLElement =>
  $$(el, "[role=spinbutton]").find((x) => x.getAttribute("aria-label") === label)!;

/** Type into the open edit input and press Enter. */
async function typeIn(el: JuniorEntrySheet, value: string): Promise<void> {
  const input = $<HTMLInputElement>(el, "input.valedit")!;
  input.value = value;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await settle(el);
}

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

  it("types a time: a tap opens the field for editing, Enter applies it, Escape keeps the old one", async () => {
    const entry: Entry = { id: "s1", kind: "sleep", at: "2026-12-02T12:00:00+00:00", end: "2026-12-02T13:30:00+00:00", date: "2026-12-02" };
    const el = await sheet({ kind: "sleep", mode: "edit", entry });
    const field = () => $$(el, "[role=spinbutton]").find((x) => x.getAttribute("aria-label") === "Start time")!;

    press(field());
    await settle(el);
    let input = $<HTMLInputElement>(el, "input.valedit")!;
    expect(input.value).toBe("12:00");
    expect(input.type).toBe("text"); // never type=time: the Mac app crashes on its picker
    input.value = "1120"; // the numeric keypad has no ":"
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await settle(el);
    expect($(el, "input.valedit")).toBeNull();
    expect(text(field())).toBe("11:20");

    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); // the keyboard opens it too
    await settle(el);
    input = $<HTMLInputElement>(el, "input.valedit")!;
    input.value = "09:00";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle(el);
    expect(text(field())).toBe("11:20"); // Escape: unchanged

    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")[0]).toMatchObject({ at: "2026-12-02T11:20", end: "2026-12-02T13:30" });
  });

  it("types an amount: a tap opens it, Enter applies it; a drag only adjusts", async () => {
    const el = await sheet({ kind: "bottle", mode: "add", day: "2026-12-02" }, BOTTLES);
    press(spin(el, "Amount in millilitres"));
    await settle(el);
    expect($<HTMLInputElement>(el, "input.valedit")!.value).toBe("120");
    await typeIn(el, "95");
    expect(text($(el, ".num"))).toContain("95");
    expect($$(el, ".pick")).toHaveLength(0); // a typed amount counts as chosen

    press(spin(el, "Amount in millilitres"), 16); // two 8-px steps up
    await settle(el);
    expect($(el, "input.valedit")).toBeNull(); // a drag never opens the input
    expect(text($(el, ".num"))).toContain("115");

    press(spin(el, "Amount in millilitres"));
    await settle(el);
    await typeIn(el, "lots"); // unreadable: kept
    expect(text($(el, ".num"))).toContain("115");
  });

  it("types a duration, which moves the end", async () => {
    const entry: Entry = { id: "s1", kind: "sleep", at: "2026-12-02T12:00:00+00:00", end: "2026-12-02T13:30:00+00:00", date: "2026-12-02" };
    const el = await sheet({ kind: "sleep", mode: "edit", entry });
    $$<HTMLButtonElement>(el, ".segbtn")[1]!.click(); // Duration
    await settle(el);
    press(spin(el, "Duration"));
    await settle(el);
    expect($<HTMLInputElement>(el, "input.valedit")!.value).toBe("1h 30m");
    await typeIn(el, "1h 45m");
    expect(text(spin(el, "Duration"))).toBe("1h 45m");

    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")[0]).toMatchObject({ at: "2026-12-02T12:00", end: "2026-12-02T13:45" });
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

  it("stops a feed started under a minute ago: asks the duration, which sets the start (end = now)", async () => {
    const entry: Entry = { id: "F", kind: "bottle", at: "2026-12-02T14:59:30+00:00", end: null, date: "2026-12-02" };
    const el = await sheet({ kind: "bottle", mode: "edit", entry, quick: true, endNow: true }, BOTTLES);
    expect(spin(el, "Duration")).toBeTruthy(); // the Duration field, not an end time
    expect(text(spin(el, "Duration"))).toBe("15m"); // the 30-day median
    expect(text(spin(el, "Start time"))).toBe("14:45"); // now − duration

    press(spin(el, "Duration"));
    await settle(el);
    await typeIn(el, "25");
    expect(text(spin(el, "Start time"))).toBe("14:35"); // the start moves, the end stays now

    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")[0]).toMatchObject({ entry_id: "F", at: "2026-12-02T14:35", end: "2026-12-02T15:00" });
  });

  it("stops a sleep started under a minute ago the same way; a typed start sets the duration", async () => {
    const entry: Entry = { id: "S", kind: "sleep", at: "2026-12-02T14:59:50+00:00", end: null, date: "2026-12-02" };
    const el = await sheet({ kind: "sleep", mode: "edit", entry, quick: true, endNow: true });
    expect(text(spin(el, "Duration"))).toBe("15m"); // no history: the default
    expect(text(spin(el, "Start time"))).toBe("14:45");

    press(spin(el, "Start time"));
    await settle(el);
    await typeIn(el, "13:30");
    expect(text(spin(el, "Duration"))).toBe("1h 30m"); // the end stays now

    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")[0]).toMatchObject({ entry_id: "S", at: "2026-12-02T13:30", end: "2026-12-02T15:00" });
  });

  it("a stop a minute or more after the start keeps the end-time field, under More", async () => {
    const entry: Entry = { id: "S", kind: "sleep", at: "2026-12-02T14:58:30+00:00", end: null, date: "2026-12-02" };
    const el = await sheet({ kind: "sleep", mode: "edit", entry, quick: true, endNow: true });
    expect(spin(el, "Start time")).toBeUndefined(); // timing folded away
    $<HTMLButtonElement>(el, ".more-btn")!.click();
    await settle(el);
    expect(spin(el, "Duration")).toBeUndefined();
    expect(text(spin(el, "End time"))).toBe("15:00");
  });

  it("deletes an entry after a confirm, with a toast to undo", async () => {
    const entry: Entry = { id: "d1", kind: "diaper", at: "2026-12-02T09:00:00+00:00", wet: true, pooped: false, date: "2026-12-02" };
    const el = await sheet({ kind: "diaper", mode: "edit", entry });
    const other = fakeCtx({ "babylog/entry/add": () => ({}) }, { babyId: "b2" });
    el.ctx = other; // another baby is shown by now, the sheet still open

    $<HTMLButtonElement>(el, ".trash")!.click(); // ask first
    await el.updateComplete;
    expect($(el, ".confirm")).not.toBeNull();

    $<HTMLButtonElement>(el, ".confirm .danger")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/delete")).toEqual([{ baby_id: "b1", entry_id: "d1" }]);
    const shown = await toast();
    expect(shown?.text).toBe("Entry deleted");

    const changed = vi.fn();
    el.addEventListener("journal-changed", changed);
    shown!.button.click(); // Undo re-adds it, to its own baby
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add")).toMatchObject([{ baby_id: "b1", kind: "diaper", wet: true, pooped: false }]);
    expect(other.calls).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await toast()).toBeNull();
  });

  it("undo restores the entry as it was, not the sheet's form", async () => {
    const sleep: Entry = { id: "S", kind: "sleep", at: "2026-12-02T14:59:30+00:00", end: null, text: "in the pram", date: "2026-12-02" };
    const bottle: Entry = { id: "B", kind: "bottle", at: "2026-12-02T13:00:00+00:00", end: "2026-12-02T13:10:00+00:00", amount_ml: null, date: "2026-12-02" };
    for (const [req, want] of [
      [{ kind: "sleep", mode: "edit", entry: sleep, quick: true, endNow: true }, { kind: "sleep", at: "2026-12-02T14:59", end: null, text: "in the pram" }],
      [{ kind: "bottle", mode: "edit", entry: bottle }, { kind: "bottle", at: "2026-12-02T13:00", end: "2026-12-02T13:10", amount_ml: null }],
    ] as [EntryRequest, Record<string, unknown>][]) {
      const el = await sheet(req);
      $<HTMLButtonElement>(el, ".trash")!.click();
      await el.updateComplete;
      $<HTMLButtonElement>(el, ".confirm .danger")!.click();
      await settle(el);
      (await toast())!.button.click();
      await settle(el);
      expect(callsOf(ctx, "babylog/entry/add")).toMatchObject([want]);
      el.remove();
    }
  });

  it("offers no undo for a photo, which can't be added again", async () => {
    const photo: Entry = { id: "P", kind: "photo", at: "2026-12-02T09:00:00+00:00", date: "2026-12-02", photo: { width: 4, height: 3 } };
    const el = await sheet({ kind: "photo", mode: "edit", entry: photo });
    $<HTMLButtonElement>(el, ".trash")!.click();
    await el.updateComplete;
    expect(text($(el, ".ctext"))).toBe("Delete this entry?");
    $<HTMLButtonElement>(el, ".confirm .danger")!.click();
    await settle(el);
    const shown = await toast();
    expect(shown?.text).toBe("Entry deleted");
    expect(shown?.button.classList.contains("close")).toBe(true);
  });

  it("says why an undo of a deleted entry failed", async () => {
    const entry: Entry = { id: "d1", kind: "diaper", at: "2026-12-02T09:00:00+00:00", wet: true, pooped: false, date: "2026-12-02" };
    const el = await sheet({ kind: "diaper", mode: "edit", entry }, {
      "babylog/entry/add": () => Promise.reject({ code: "failed", message: "The database is closed" }),
    });
    $<HTMLButtonElement>(el, ".trash")!.click();
    await el.updateComplete;
    $<HTMLButtonElement>(el, ".confirm .danger")!.click();
    await settle(el);
    const changed = vi.fn();
    el.addEventListener("journal-changed", changed);
    (await toast())!.button.click();
    await settle(el);
    expect(await toast()).toMatchObject({ text: "The database is closed", error: true });
    expect(changed).not.toHaveBeenCalled();
  });

  it("closing the scrim writes nothing", async () => {
    const el = await sheet({ kind: "sleep", mode: "add", day: "2026-12-02" });
    $<HTMLElement>(el, ".scrim")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([]);
  });
});
