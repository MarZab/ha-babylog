// <junior-entry-sheet> (src/babylog/entry-sheet.ts): the one editor for every kind of entry.
// Its pure helpers, and the writes add / edit / quick-stop / delete make through babylog/entry/*.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setTimeZone } from "../../src/babylog/common.js";
import "../../src/babylog/entry-sheet.js";
import { datePart, type JuniorEntrySheet, median, parseClock, roundStep, timePart, withDate, withTime } from "../../src/babylog/entry-sheet.js";
import type { AddRequest, EntryRequest } from "../../src/babylog/entry-open.js";
import type { Entry } from "../../src/babylog/types.js";
import { mount, settle } from "../kit/fake-hass.js";
import { $, $$, callsOf, fakeCtx, leave, text, toast, type TestCtx } from "./ctx.js";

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

async function sheet(req: EntryRequest | AddRequest, handlers: Record<string, (m: Record<string, unknown>) => unknown> = {}): Promise<JuniorEntrySheet> {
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

  it("picks a usual amount, which is marked", async () => {
    const el = await sheet({ kind: "bottle", mode: "add", day: "2026-12-02" }, BOTTLES);
    $$<HTMLButtonElement>(el, ".pick")[1]!.click(); // 150
    await settle(el);
    expect(text($(el, ".num"))).toContain("150");
    expect($$(el, ".pick.on").map(text)).toEqual(["150"]);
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
    expect($$(el, ".pick.on")).toHaveLength(0); // not one of the usual ones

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

  it("asks what to add, then opens that form for the day", async () => {
    const el = await sheet({ choose: true, day: "2026-12-01" });
    const dialog = $(el, "ha-adaptive-dialog");
    $<HTMLButtonElement>(el, '.kind[data-kind="diaper"]')!.click();
    await settle(el);
    expect(text($(el, "h3"))).toBe("New diaper");
    expect($(el, "ha-adaptive-dialog")).toBe(dialog); // it stays up
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add")[0]).toMatchObject({ kind: "diaper", at: "2026-12-01T12:00" });
  });

  it("does not offer a breast feed when the baby is not breastfed", async () => {
    const el = await sheet({ choose: true });
    expect($$(el, ".kind").map((k) => k.dataset.kind)).toEqual(["comment", "bottle", "feeding", "sleep", "diaper"]);
    el.ctx = { ...ctx, baby: { ...ctx.baby!, settings: { breastfeeding: false } } };
    await settle(el);
    expect($$(el, ".kind").map((k) => k.dataset.kind)).toEqual(["comment", "bottle", "sleep", "diaper"]);
  });

  it("shows an entry's note at once, and one without it on request", async () => {
    const entry: Entry = { id: "d1", kind: "diaper", at: "2026-12-02T12:00:00+00:00", date: "2026-12-02", wet: true, text: "rash" };
    const el = await sheet({ kind: "diaper", mode: "edit", entry });
    expect($<HTMLElement & { value: string }>(el, ".note")!.value).toBe("rash");
    expect(customElements.get("wa-textarea")).toBeTruthy(); // the field is there, not just its tag
    el.open({ kind: "diaper", mode: "add" });
    await settle(el);
    expect($(el, ".note")).toBeNull();
    $<HTMLElement>(el, ".more-btn")!.click();
    await settle(el);
    expect($(el, ".note")).not.toBeNull();
  });

  it("says when the entry is gone", async () => {
    const entry: Entry = { id: "d1", kind: "diaper", at: "2026-12-02T12:00:00+00:00", date: "2026-12-02", wet: true };
    const el = await sheet({ kind: "diaper", mode: "edit", entry }, {
      "babylog/entry/update": () => {
        throw { code: "not_found", message: "gone" };
      },
    });
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(text($(el, ".err"))).toBe("This entry no longer exists (deleted in the app?).");
  });

  it("adds picked photos on Save, the text as their caption; a failed one stays", async () => {
    const el = await sheet({ kind: "comment", mode: "add", day: "2026-12-02" });
    const sent: URLSearchParams[] = [];
    let ok = false;
    ctx.hass.fetchWithAuth = vi.fn(async (url: string) => {
      sent.push(new URL(url, "http://ha").searchParams);
      const good = ok || sent.length === 1;
      return new Response(JSON.stringify(good ? {} : { message: "Too big" }), { status: good ? 200 : 413 });
    }) as never;
    const file = (name: string) => new File(["x"], name, { type: "image/jpeg" });
    el._pick(el._form!, [file("a.jpg"), file("b.jpg")]);
    el._set({ text: "Snow" });
    await settle(el);
    expect($$(el, ".photo-tile")).toHaveLength(2);
    expect(sent).toEqual([]); // nothing until Save

    $<HTMLButtonElement>(el, ".save")!.click();
    await vi.waitFor(() => expect($(el, ".err")).not.toBeNull());
    expect(text($(el, ".err"))).toBe("b.jpg: Too big");
    expect($$(el, ".photo-tile")).toHaveLength(1);
    ok = true;
    $<HTMLButtonElement>(el, ".save")!.click();
    await vi.waitFor(() => expect($(el, ".sheet")).toBeNull());
    expect(sent.map((d) => d.get("caption"))).toEqual(["Snow", "Snow", "Snow"]);
    const ids = sent.map((d) => d.get("id"));
    expect(ids[0]).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
    expect(ids[2]).toBe(ids[1]); // the same photo again: the server keeps one
    expect(ids[1]).not.toBe(ids[0]);
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([]); // no note besides
  });

  /** A sheet for a note, its uploads answered by the test, one after the other. */
  async function uploads(): Promise<{ el: JuniorEntrySheet; sent: string[]; answer: (ok?: boolean) => Promise<void> }> {
    const el = await sheet({ kind: "comment", mode: "add", day: "2026-12-02" });
    const sent: string[] = [];
    const waiting: ((r: Response) => void)[] = [];
    ctx.hass.fetchWithAuth = vi.fn((_url: string, init?: RequestInit) => {
      sent.push((init!.body as File).name);
      return new Promise<Response>((resolve) => waiting.push(resolve));
    }) as never;
    const answer = async (ok = true): Promise<void> => {
      await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0));
      waiting.shift()!(new Response(JSON.stringify(ok ? {} : { message: "Too big" }), { status: ok ? 200 : 413 }));
      await settle(el);
    };
    return { el, sent, answer };
  }
  const jpg = (name: string): File => new File(["x"], name, { type: "image/jpeg" });
  const closed = (el: JuniorEntrySheet) => vi.waitFor(() => expect($(el, ".sheet")).toBeNull());

  it("keeps an upload that fails after closing apart from the next entry, and shows it again", async () => {
    const { el, sent, answer } = await uploads();
    el._pick(el._form!, [jpg("a.jpg")]);
    el._set({ text: "Snow" });
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    await leave(el); // it goes on: nothing to ask
    await closed(el);

    el.open({ kind: "bottle", mode: "add" });
    await answer(false);
    expect(text($(el, "h3"))).toBe("New bottle");
    expect($(el, ".err")).toBeNull();
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add")).toMatchObject([{ kind: "bottle" }]);
    expect(sent).toEqual(["a.jpg"]);

    await vi.waitFor(() => expect(text($(el, "h3"))).toBe("New note")); // back, with everything
    expect(text($(el, ".err"))).toBe("a.jpg: Too big");
    expect($$(el, ".photo-tile")).toHaveLength(1);
    expect($<HTMLElement & { value: string }>(el, ".note")!.value).toBe("Snow");
  });

  it("an upload that ends after closing reloads the list and leaves the next entry open", async () => {
    const { el, answer } = await uploads();
    const changed = vi.fn();
    el.addEventListener("journal-changed", changed);
    el._pick(el._form!, [jpg("a.jpg")]);
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    $<HTMLElement>(el, ".x")!.click();
    await closed(el);
    el.open({ kind: "comment", mode: "add" });
    el._pick(el._form!, [jpg("b.jpg")]);
    el._set({ text: "Second" });
    await answer();
    expect(changed).toHaveBeenCalledOnce();
    await new Promise((r) => setTimeout(r, 260)); // longer than closing takes
    expect($<HTMLElement & { value: string }>(el, ".note")!.value).toBe("Second");
    expect($$(el, ".photo-tile")).toHaveLength(1);
  });

  it("sends every picked photo, also when tiles are tapped meanwhile", async () => {
    const { el, sent, answer } = await uploads();
    el._pick(el._form!, [jpg("a.jpg"), jpg("b.jpg"), jpg("c.jpg")]);
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    $<HTMLButtonElement>(el, ".rm")!.click();
    el._pick(el._form!, [jpg("d.jpg")]); // the file dialog was still open
    await answer();
    await answer();
    await answer();
    expect(sent).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    await closed(el);
  });

  it("writes no note for a text that already went with a photo", async () => {
    const { el, answer } = await uploads();
    el._pick(el._form!, [jpg("a.jpg"), jpg("b.jpg")]);
    el._set({ text: "Snow" });
    $<HTMLButtonElement>(el, ".save")!.click();
    await answer();
    await answer(false);
    $<HTMLButtonElement>(el, ".rm")!.click();
    await settle(el);
    $<HTMLButtonElement>(el, ".save")!.click();
    await closed(el);
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([]);
  });

  it("asks before a typed note or picked photos are lost", async () => {
    const el = await sheet({ kind: "comment", mode: "add" });
    el._set({ text: "First smile" });
    await settle(el);
    await leave(el);
    await settle(el);
    expect(text($(el, ".ctext"))).toBe("Discard this note?");
    $<HTMLElement>(el, ".keep")!.click();
    await settle(el);
    expect($<HTMLElement & { value: string }>(el, ".note")!.value).toBe("First smile");
    await leave(el);
    await settle(el);
    $<HTMLElement>(el, ".danger")!.click();
    await closed(el);
    expect(ctx.calls).toEqual([]);
  });

  it("a bottle without an amount keeps none when something else is edited", async () => {
    const entry: Entry = { id: "b9", kind: "bottle", at: "2026-12-02T12:00:00+00:00", end: "2026-12-02T12:15:00+00:00", date: "2026-12-02" };
    const el = await sheet({ kind: "bottle", mode: "edit", entry }, BOTTLES);
    expect(text($(el, ".num"))).toBe("–mL");
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")[0]).toMatchObject({ entry_id: "b9", amount_ml: null });
    await closed(el);
    el.open({ kind: "bottle", mode: "edit", entry });
    await settle(el);
    $$<HTMLButtonElement>(el, ".pick")[0]!.click();
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/update")[1]).toMatchObject({ amount_ml: 120 });
  });

  it("a new bottle has the end it shows, also without any history", async () => {
    const el = await sheet({ kind: "bottle", mode: "add", day: "2026-12-02" });
    const shown = text(spin(el, "Duration"));
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    expect(shown).toBe("15m");
    expect(callsOf(ctx, "babylog/entry/add")[0]).toMatchObject({ at: "2026-12-02T15:00", end: "2026-12-02T15:15" });
  });

  it("writes a caption and time changed before a retry to the photo that had arrived", async () => {
    const el = await sheet({ kind: "comment", mode: "add", day: "2026-12-02" });
    let first = true;
    ctx.hass.fetchWithAuth = vi.fn(async (url: string) => {
      if (first) ((first = false), (() => { throw new TypeError("Failed to fetch"); })()); // it arrived, its answer did not
      const id = new URL(url, "http://ha").searchParams.get("id");
      return new Response(JSON.stringify({ id, kind: "photo", at: "2026-12-02T15:00:00+00:00", text: "Snow" }));
    }) as never;
    el._pick(el._form!, [jpg("a.jpg")]);
    const { id } = el._form!.photos[0];
    el._set({ text: "Snow" });
    $<HTMLButtonElement>(el, ".save")!.click();
    await vi.waitFor(() => expect($(el, ".err")).not.toBeNull());
    el._set({ text: "Snow!", start: "2026-12-02T09:00" });
    $<HTMLButtonElement>(el, ".save")!.click();
    await closed(el);
    expect(callsOf(ctx, "babylog/entry/update")).toEqual([{ baby_id: "b1", entry_id: id, text: "Snow!", at: "2026-12-02T09:00" }]);
  });

  it("says on another tab that a write failed, and opens again when back, for its own baby", async () => {
    const ha = document.body.appendChild(document.createElement("home-assistant"));
    const said: string[] = [];
    ha.addEventListener("hass-notification", (e) => said.push((e as CustomEvent<{ message: string }>).detail.message));
    let fail!: (e: unknown) => void;
    const el = await sheet({ kind: "diaper", mode: "add" }, { "babylog/entry/add": () => new Promise((_, reject) => (fail = reject)) });
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    $<HTMLElement>(el, ".x")!.click();
    await closed(el);
    const parent = el.parentNode!;
    el.remove();
    fail({ code: "failed", message: "The database is closed" });
    await settle(el);
    expect(said).toEqual(["Not saved (New diaper, Leon): The database is closed"]);
    el.ctx = { ...ctx, babyId: "b2" };
    parent.append(el);
    await settle(el);
    expect(text($(el, "h3"))).toBe("New diaperFor Leon");
    expect(text($(el, ".err"))).toBe("The database is closed");
  });

  it("comes back with the question when it was swiped down with a note in it", async () => {
    const el = await sheet({ kind: "comment", mode: "add" });
    el._set({ text: "First smile" });
    await settle(el);
    const dialog = $(el, "ha-adaptive-dialog")!;
    dialog.dispatchEvent(new Event("touchmove", { bubbles: true }));
    await leave(el); // Home Assistant's sheet lets go of itself after a swipe
    await vi.waitFor(() => expect($(el, "ha-adaptive-dialog")).not.toBe(dialog));
    expect(text($(el, ".ctext"))).toBe("Discard this note?");
    expect($<HTMLElement & { value: string }>(el, ".note")!.value).toBe("First smile");
    $<HTMLElement>(el, ".danger")!.click();
    await closed(el);
    expect(ctx.calls).toEqual([]);
  });

  it("a save that fails while the sheet is closing comes back with the reason", async () => {
    for (const way of ["outside", "swipe"]) {
      let fail!: (e: unknown) => void;
      const el = await sheet({ kind: "bottle", mode: "add" }, { "babylog/entry/add": () => new Promise((_, reject) => (fail = reject)) });
      const dialog = $(el, "ha-adaptive-dialog")!;
      $<HTMLButtonElement>(el, ".save")!.click();
      await settle(el);
      if (way === "swipe") dialog.dispatchEvent(new Event("touchmove", { bubbles: true }));
      dialog.dispatchEvent(new CustomEvent("wa-hide", { cancelable: true }));
      fail({ code: "failed", message: "The database is closed" });
      await settle(el);
      dialog.dispatchEvent(new CustomEvent("closed"));
      await settle(el);
      expect($(el, "ha-adaptive-dialog")).not.toBe(dialog);
      expect(text($(el, ".err"))).toBe("The database is closed");
      expect($(el, ".ctext")).toBeNull();
      el.remove();
    }
  });

  it("Escape closes only the calendar, and is not left to the browser", async () => {
    const el = await sheet({ kind: "bottle", mode: "add" });
    el._amountTo(170);
    el._span("end");
    await settle(el);
    $<HTMLElement>(el, ".datefield")!.click();
    await settle(el);
    expect($(el, ".cal")).not.toBeNull();
    const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, composed: true });
    $(el, "h3")!.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    await settle(el);
    expect($(el, ".cal")).toBeNull();
    expect(text($(el, ".num"))).toBe("170mL");
    await leave(el);
    await closed(el);
  });

  it("shows a failed write when back on the tab, after another one ended while away", async () => {
    const answers: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
    const el = await sheet({ kind: "bottle", mode: "add" }, { "babylog/entry/add": () => new Promise((resolve, reject) => answers.push({ resolve, reject })) });
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    await leave(el);
    await closed(el);
    el.open({ kind: "diaper", mode: "add" });
    await settle(el);
    $<HTMLButtonElement>(el, ".save")!.click();
    await settle(el);
    answers[0].reject({ code: "failed", message: "The database is closed" });
    await settle(el);
    const parent = el.parentNode!;
    el.remove();
    answers[1].resolve({});
    await settle(el);
    parent.append(el);
    await settle(el);
    expect(text($(el, "h3"))).toBe("New bottle");
    expect(text($(el, ".err"))).toBe("The database is closed");
  });

  it("dragging a value is not swiping the sheet", async () => {
    const el = await sheet({ kind: "bottle", mode: "add" });
    const swipe = vi.fn();
    $(el, "ha-adaptive-dialog")!.addEventListener("touchstart", swipe);
    for (const field of $$(el, "[role=spinbutton]")) field.dispatchEvent(new Event("touchstart", { bubbles: true }));
    expect($$(el, "[role=spinbutton]")).toHaveLength(3);
    expect(swipe).not.toHaveBeenCalled();
    $(el, "h3")!.dispatchEvent(new Event("touchstart", { bubbles: true }));
    expect(swipe).toHaveBeenCalledOnce();
  });

  it("closing the scrim writes nothing", async () => {
    const el = await sheet({ kind: "sleep", mode: "add", day: "2026-12-02" });
    await leave(el);
    await settle(el);
    expect(callsOf(ctx, "babylog/entry/add")).toEqual([]);
  });
});
