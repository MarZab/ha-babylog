// <junior-entry-sheet>: the one editor for every kind of log entry, for adding and editing.
// In Home Assistant's ha-adaptive-dialog: a bottom sheet on phones, a dialog on desktop.
//
// A bubbling `entry-edit` event (openEntry(), openAdd()) reaches the tab that owns the sheet, which
// passes it on with `el.open(request)`. After a write it fires `journal-changed` so the tab reloads.
//
// - Amounts, times and durations are dragged, or typed after a tap (or Enter / Space).
// - A session stopped under a minute after its start was started late: the duration sets the start.
// - Picked photos are added on Save, with the text as their caption.
// - Closing asks first when a note or photos would be lost. A write goes on when the sheet is closed;
//   if it fails, the sheet comes back with what was entered and the reason.

import { mdiChevronLeft, mdiChevronRight, mdiClose, mdiImageOutline, mdiMinus, mdiPlus, mdiTrashCanOutline } from "@mdi/js";
import { css, html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";

import { addDays, addMonths, weekday } from "../kit/dates.js";
import "@home-assistant/webawesome/dist/components/textarea/textarea.js";
import "../kit/ha/adaptive-dialog.js";
import "../kit/ha/button.js";
import { showToast } from "../kit/toast.js";
import { baseStyles, day, dot, errMsg, HA, ICON, icon, sheetStyles, spinner, TINT } from "./common.js";
import {
  addMinutes, durationText, type EntryForm, KINDS, local, mediaFiles, minutesBetween, parseDuration, payload, uploadPhoto,
} from "./journal.js";
import { mode, topValues } from "./quicklog.js";
import type { AddRequest, EntryRequest } from "./entry-open.js";
import type { Ctx, Entry, EntryKind } from "./types.js";

const SESSIONS: EntryKind[] = ["sleep", "feeding", "bottle"];
const FEED_KINDS: EntryKind[] = ["bottle", "feeding"];
const AMOUNT_STEP = 10;
const AMOUNT_MAX = 2000;
const TIME_STEP = 5; // minutes per drag step on a time / duration field
const DEFAULT_AMOUNT = 120;
const DEFAULT_DUR = 15;
const LATE_START_MS = 60 * 1000; // a stop this soon after the start: the session was started late

/** A drag field that a tap turns into a typed input. */
type Editable = "start" | "end" | "dur" | "amount";

// MARK: pure helpers (tested in test/babylog/entry-sheet.test.ts)

/** The "HH:MM" of a datetime-local value ("2026-12-12T18:05" -> "18:05"). */
export const timePart = (v: string): string => v.slice(11, 16);
/** The "YYYY-MM-DD" of a datetime-local value. */
export const datePart = (v: string): string => v.slice(0, 10);
/** A datetime-local value with its date replaced (its time kept). */
export const withDate = (v: string, date: string): string => `${date}T${timePart(v) || "12:00"}`;
/** A datetime-local value with its time ("HH:MM") replaced (its date kept). */
export const withTime = (v: string, time: string): string => `${datePart(v)}T${time}`;

/** A typed clock time as "HH:MM", or null: "7:05", "07.05", "705", "1330", "7" (7:00). */
export function parseClock(text: string): string | null {
  const t = text.trim();
  const m = t.match(/^(\d{1,2})[:.h ]?(\d{2})$/) ?? t.match(/^(\d{1,2})()$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] || 0);
  return h < 24 && min < 60 ? `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}` : null;
}

/** The median of some numbers (the mean of the middle two when even), or null when empty. */
export function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/** Round minutes to the nearest step (for a duration default). */
export const roundStep = (min: number, step = TIME_STEP): number => Math.max(0, Math.round(min / step) * step);

interface Form {
  ctx: Ctx; // the baby it was opened for, also when another one is shown since
  entry?: Entry; // as it was before any edit, for Undo
  kind: EntryKind;
  mode: "add" | "edit";
  id?: string;
  quick: boolean;
  title: string;
  subtitle?: string;
  start: string; // datetime-local, HA's zone
  end: string | null; // null = running (sessions)
  spanMode: "end" | "duration";
  /** The end is fixed (a late-started session stopped now): the duration moves the start. */
  endFixed: boolean;
  dur: number; // minutes
  amount: number;
  amountSet: boolean;
  left: boolean;
  right: boolean;
  wet: boolean;
  pooped: boolean;
  text: string;
  saving: boolean;
  error: string | null;
  photos: Photo[]; // picked, added on Save
  uploading: number; // photos still to go
  captioned: string | null; // the text went with a photo that was added: no note of its own
}

interface Photo {
  id: string; // of the entry it becomes, so that sending it again (after a lost answer) adds it once
  file: File;
  src: string; // an object URL for its tile
  at?: string; // the time it was sent with before, when that failed
}

/** An entry id. Not crypto.randomUUID(): browsers have that only on https. */
const newId = (): string => {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b, i) => (i === 6 ? (b & 15) | 64 : i === 8 ? (b & 63) | 128 : b).toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5").toUpperCase();
};

/** The element with the focus, inside shadow roots too. */
const focused = (): HTMLElement | null => {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el as HTMLElement | null;
};

/** Escape is the dialog's to handle, not the browser's too: that closes it for good when it is held
 * more than once. */
const escape = {
  capture: true, // before the dialog, which stops the event
  handleEvent: (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") ev.preventDefault();
  },
};

/** Dragging a value is not swiping the sheet down. */
const own = (ev: Event): void => ev.stopPropagation();

/** What "Add" offers. */
const ADD: { kind: EntryKind; label: string }[] = [
  { kind: "comment", label: "Note or photos" },
  { kind: "bottle", label: "Bottle" },
  { kind: "feeding", label: "Breast" },
  { kind: "sleep", label: "Sleep" },
  { kind: "diaper", label: "Diaper" },
];

export class JuniorEntrySheet extends LitElement {
  static properties = { ctx: { attribute: false } };
  declare ctx?: Ctx;

  _form: Form | null = null;
  _choose: AddRequest | null = null; // asking what to add
  _closing = false; // on its way out, for good: by _close(), or let go by _hide()
  _open = true; // what the dialog is told; it knows itself when it is left by a tap outside or Escape
  _key = 0; // of the dialog element: a new one opens anew
  _touch = false; // a finger is moving in the sheet: it closes by a swipe
  _confirm: "delete" | "discard" | null = null; // the question in place of the buttons
  _failed: Form[] = []; // writes that failed after their sheet was closed: shown again
  _opener: HTMLElement | null = null; // had the focus before the sheet
  _cal: { field: "start" | "end"; month: string; x: number } | null = null; // the open calendar
  _amounts: number[] | null = null; // 30-day bottle amounts (picks + default), fetched on open
  _amountsOf: string | null = null; // the baby they are of
  _durations: Record<string, number[]> = {}; // recent session lengths per kind (median default)
  _drag: { startY: number; start: number } | null = null; // active time/number drag

  get _tz(): string | undefined {
    return HA.tz ?? (this.ctx?.hass?.config?.time_zone || undefined);
  }
  get _lang(): string {
    return this.ctx?.lang ?? navigator.language;
  }
  _nowLocal(): string {
    return local(new Date(), this._tz);
  }

  // MARK: open / close

  connectedCallback(): void {
    super.connectedCallback();
    this._key++; // a dialog does not open again by itself on a page it was taken from
    for (const photo of this._pictures()) photo.src ||= URL.createObjectURL(photo.file);
    this.requestUpdate();
    this._showFailed();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this._closing) this._closed();
    this._freePictures();
  }

  _freePictures(): void {
    for (const photo of this._pictures()) {
      URL.revokeObjectURL(photo.src);
      photo.src = "";
    }
  }

  _pictures(): Photo[] {
    return [...(this._form ? [this._form] : []), ...this._failed].flatMap((f) => f.photos);
  }

  /** Open the sheet for a request (from the `entry-edit` event). */
  open(req: EntryRequest | AddRequest): void {
    if (!this._form && !this._choose) this._opener = focused();
    // From the choice of what to add the sheet stays up.
    if (!this._choose || this._closing) this._key++;
    this._closing = this._touch = false;
    this._open = true;
    if (this._form) this._drop(this._form);
    if ("choose" in req) {
      this._choose = req;
      this._form = null;
      this.requestUpdate();
      return;
    }
    const tz = this._tz;
    const e = req.entry;
    const session = SESSIONS.includes(req.kind);
    const start = e?.at ? local(e.at, tz) : req.day && req.day !== datePart(this._nowLocal()) ? `${req.day}T12:00` : this._nowLocal();
    let end: string | null = e?.end ? local(e.end, tz) : null;
    // Stopped within a minute of its start: it was started late, so ask how long it really ran
    // (the duration, end fixed at now) instead of an end time.
    const late = session && !!req.endNow && !!e?.at && !e.end && Date.now() - new Date(e.at).getTime() < LATE_START_MS;
    if (session && req.endNow && !end) end = this._nowLocal();
    const spanMode = late || (req.mode === "add" && session && req.kind !== "sleep") ? "duration" : "end";
    const dur = late ? DEFAULT_DUR : end ? Math.max(0, minutesBetween(start, end) ?? 0) : DEFAULT_DUR;
    if (spanMode === "duration" && !end) end = addMinutes(start, dur); // as shown, also before the history is there
    if (this._amountsOf !== this.ctx?.babyId) this._amounts = null;
    const form: Form = {
      ctx: this.ctx!, entry: e,
      kind: req.kind, mode: req.mode, id: e?.id, quick: !!req.quick,
      title: req.title ?? `${req.mode === "add" ? "New" : "Edit"} ${KINDS[req.kind].label.toLowerCase()}`,
      subtitle: req.subtitle,
      start: late && end ? addMinutes(end, -dur) : start, end,
      spanMode,
      endFixed: late,
      dur, amount: e?.amount_ml ?? DEFAULT_AMOUNT, amountSet: e?.amount_ml != null,
      left: !!e?.left_breast, right: !!e?.right_breast, wet: e?.wet ?? true, pooped: !!e?.pooped,
      text: e?.text ?? "", saving: false, error: null, photos: [], uploading: 0, captioned: null,
    };
    this._form = form;
    this._confirm = null;
    this._cal = null;
    this._edit = null;
    this._choose = null;
    this._shownMore = !req.quick && !!e?.text; // its note
    this.requestUpdate();
    // Fetch the history that seeds amounts / durations, then apply the defaults.
    if (FEED_KINDS.includes(req.kind) || late) void this._loadHistory(form);
  }

  _close(): void {
    if (this._closing) return;
    this._closing = true;
    this._open = false; // _closed() follows, once it is out of sight
    if (!this.isConnected) return this._closed();
    this.requestUpdate();
  }

  /** The dialog is about to close: hold it to ask, or to close the calendar first. */
  _hide(ev: Event): void {
    if (this._closing) return;
    const f = this._form;
    if (this._touch) {
      // Swiped, it cannot be held: _closed() brings it back when it has to ask.
      if (f && !f.saving && this._unsaved(f)) return;
    } else if (this._cal) {
      ev.preventDefault();
      return this._closeCal();
    } else if (this._asks()) return ev.preventDefault();
    this._closing = true; // a write that fails from here on brings its form back
  }

  /** The dialog is closed. */
  _closed(): void {
    if (!this._closing && this._asks()) {
      this._cal = null;
      this._key++;
      return;
    }
    if (this._form) this._drop(this._form);
    this._form = this._choose = null;
    this._cal = this._edit = this._confirm = null;
    this._closing = false;
    this._open = true;
    this.requestUpdate();
    if (this._opener?.isConnected) this._opener.focus({ preventScroll: true });
    this._opener = null;
    this._showFailed();
  }

  /** Would closing lose a note or picked photos? */
  _unsaved(f: Form): boolean {
    const text = f.text.trim();
    return f.photos.length > 0 || (text !== (f.entry?.text ?? "").trim() && text !== f.captioned);
  }

  /** Ask whether to discard what would be lost, if anything. */
  _asks(): boolean {
    const f = this._form;
    if (!f || f.saving || !this._unsaved(f)) return false;
    this._set2({ _confirm: "discard" });
    return true;
  }

  /** A form is let go: free its pictures, unless it is still being written or comes back. */
  _drop(f: Form): void {
    if (f.saving || this._failed.includes(f)) return;
    for (const photo of f.photos) URL.revokeObjectURL(photo.src);
  }

  /** A write is done: close its sheet, when it is still the one shown. */
  _done(f: Form): void {
    f.saving = false;
    if (this._form === f) this._close();
  }

  /** A write failed: say so in its sheet. Closed since, it comes back once no other is open. */
  _fail(f: Form, error: string): void {
    f.saving = false;
    f.error = error;
    if (this._form !== f || this._closing) this._failed.push(f);
    if (!this.isConnected) {
      // On another tab or page by now: Home Assistant says it there; back here the sheet opens.
      this._freePictures();
      const message = `Not saved (${f.title}, ${f.ctx.baby?.name ?? ""}): ${error}`;
      document.querySelector("home-assistant")?.dispatchEvent(new CustomEvent("hass-notification", { detail: { message } }));
    }
    this._showFailed();
    this.requestUpdate();
  }

  _showFailed(): void {
    if (!this.isConnected || this._form || this._choose || !this._failed.length) return;
    this._opener = focused();
    this._form = this._failed.shift()!;
    this._key++;
    this._closing = this._touch = false;
    this._open = true;
    this._shownMore = !this._form.quick && !!this._form.text;
    this.requestUpdate();
  }

  protected updated(): void {
    // keep the calendar popover inside the sheet
    const calEl = this.shadowRoot?.querySelector<HTMLElement>(".cal");
    if (calEl && this._cal) {
      const host = this.shadowRoot!.querySelector<HTMLElement>(".sheet");
      const max = (host?.clientWidth ?? 320) - calEl.offsetWidth - 12;
      calEl.style.left = `${Math.max(8, Math.min(this._cal.x, max))}px`;
    }
  }

  async _loadHistory(f: Form): Promise<void> {
    const { kind } = f;
    let amounts: number[] = [];
    try {
      const res = await f.ctx.ws<{ entries: Entry[] }>("babylog/entries", { kinds: [kind], limit: 200 });
      const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
      const recent = res.entries.filter((e) => new Date(e.at).getTime() >= cutoff);
      if (this._form !== f) return; // another entry, maybe another baby's
      amounts = recent.filter((e) => e.amount_ml != null).map((e) => e.amount_ml as number);
      this._durations[kind] = recent
        .filter((e) => e.end)
        .map((e) => (new Date(e.end!).getTime() - new Date(e.at).getTime()) / 60000)
        .filter((m) => m > 0 && m < 240);
    } catch {
      if (this._form !== f) return;
      this._durations[kind] = [];
    }
    this._amounts = amounts;
    this._amountsOf = f.ctx.babyId;
    // Apply the defaults only while the user has not touched the value yet.
    if (!f.saving) {
      if (!f.amountSet && kind === "bottle" && amounts.length) f.amount = mode(amounts) ?? f.amount;
      if ((f.mode === "add" || f.endFixed) && f.spanMode === "duration" && this._edit !== "dur" && !this._drag) {
        const med = median(this._durations[kind] ?? []);
        if (med != null) {
          f.dur = roundStep(med);
          this._durChanged();
        }
      }
    }
    this.requestUpdate();
  }

  // MARK: writes

  _err(err: unknown): string {
    if ((err as { code?: string } | null)?.code === "not_found") return "This entry no longer exists (deleted in the app?).";
    return errMsg(err);
  }

  _changed(): void {
    this.dispatchEvent(new CustomEvent("journal-changed", { bubbles: true, composed: true }));
  }

  /** A bottle logged without an amount keeps none until one is chosen. Stopping it asks for it. */
  _noAmount(f: Form): boolean {
    return f.kind === "bottle" && f.mode === "edit" && !f.quick && !f.amountSet;
  }

  /** The EntryForm payload() understands, from the sheet's form. */
  _entryForm(f: Form): EntryForm {
    const running = SESSIONS.includes(f.kind) && f.end == null;
    const end = SESSIONS.includes(f.kind) ? (running ? "" : (f.spanMode === "duration" ? addMinutes(f.start, f.dur) : (f.end ?? ""))) : "";
    return {
      mode: f.mode, id: f.id, kind: f.kind, at: f.start, end, dur: "", text: f.text,
      wet: f.wet, pooped: f.pooped, left: f.left, right: f.right,
      amount: f.kind === "bottle" && !this._noAmount(f) ? String(f.amount) : "", saving: false, error: null,
    };
  }

  async _save(): Promise<void> {
    const f = this._form;
    if (!f || f.saving) return;
    if (f.photos.length) return this._addPhotos(f);
    const text = f.text.trim();
    if (f.kind === "comment" && f.mode === "add" && (!text || text === f.captioned)) return this._close(); // nothing (more) to write
    f.saving = true;
    f.error = null;
    this.requestUpdate();
    try {
      const data = payload(this._entryForm(f));
      if (f.mode === "add") await f.ctx.ws("babylog/entry/add", { kind: f.kind, ...data });
      else await f.ctx.ws("babylog/entry/update", { entry_id: f.id, ...data });
      this._changed();
      this._done(f);
    } catch (err) {
      this._fail(f, this._err(err));
    }
  }

  async _delete(): Promise<void> {
    const f = this._form;
    if (!f?.id || f.saving) return;
    f.saving = true;
    f.error = null;
    this.requestUpdate();
    try {
      await f.ctx.ws("babylog/entry/delete", { entry_id: f.id });
      this._changed();
      this._done(f);
      // A photo's file can't be added again from here, so its delete offers no Undo.
      const action = f.entry && f.kind !== "photo" ? { label: "Undo", run: this._undoDelete(f.ctx, f.entry) } : undefined;
      showToast(this, { text: "Entry deleted", action });
    } catch (err) {
      if (this._form === f) this._confirm = null;
      this._fail(f, this._err(err));
    }
  }

  /** Re-add a soft-deleted entry as it was, not as edited in the sheet (its id is gone, as the
   * diaper clear's undo). */
  _undoDelete(ctx: Ctx, e: Entry): () => Promise<void> {
    const data = payload({
      mode: "add", kind: e.kind, at: local(e.at, this._tz), end: e.end ? local(e.end, this._tz) : "", dur: "",
      text: e.text ?? "", wet: !!e.wet, pooped: !!e.pooped, left: !!e.left_breast, right: !!e.right_breast,
      amount: e.amount_ml == null ? "" : String(e.amount_ml), saving: false, error: null,
    });
    return async () => {
      await ctx.ws("babylog/entry/add", { kind: e.kind, ...data });
      this._changed();
    };
  }

  // MARK: field edits

  _set(patch: Partial<Form>): void {
    if (this._form) Object.assign(this._form, patch);
    this.requestUpdate();
  }

  _toggle(field: "left" | "right" | "wet" | "pooped"): void {
    if (this._form) ((this._form[field] = !this._form[field]), this.requestUpdate());
  }

  _amountTo(v: number): void {
    if (!this._form) return;
    this._form.amount = Math.max(0, Math.min(AMOUNT_MAX, v));
    this._form.amountSet = true;
    this.requestUpdate();
  }

  /** Toggle the session end between "now" and running (no end). */
  _toggleEnd(): void {
    const f = this._form;
    if (!f) return;
    f.end = f.end == null ? this._nowLocal() : null;
    if (f.end) f.dur = Math.max(0, minutesBetween(f.start, f.end) ?? 0);
    this.requestUpdate();
  }

  _span(mode: "end" | "duration"): void {
    const f = this._form;
    if (!f) return;
    if (mode === "end" && f.spanMode !== "end") f.end = addMinutes(f.start, f.dur);
    if (mode === "duration" && f.spanMode !== "duration") {
      if (f.end == null) f.end = this._nowLocal();
      f.dur = Math.max(0, minutesBetween(f.start, f.end) ?? 0);
    }
    f.spanMode = mode;
    this.requestUpdate();
  }

  // drag a time field (5-min steps), the duration (5-min steps) or the amount (10-mL steps);
  // a tap (no drag), or Enter / Space, turns the field into a typed input instead
  _dragBaseVal = ""; // the field value when a time drag began
  _dragMoved = false; // the current drag changed the value (else it was a tap)
  _edit: Editable | null = null; // the field being typed into
  _down(ev: PointerEvent, start: number): void {
    (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
    this._dragMoved = false;
    this._drag = { startY: ev.clientY, start };
  }
  /** Drag steps since the press (px per step), or null before the drag moved a whole step. */
  _steps(ev: PointerEvent, px: number): number | null {
    if (!this._drag) return null;
    const steps = Math.round((this._drag.startY - ev.clientY) / px);
    if (steps) this._dragMoved = true;
    return this._dragMoved ? steps : null;
  }
  /** End a press: a tap opens the field for typing, a drag applies `after`. */
  _up(field: Editable, tap: boolean, after: () => void): void {
    const wasPress = this._drag != null;
    this._drag = null;
    if (wasPress && !this._dragMoved && tap) this._startEdit(field);
    else if (this._dragMoved) after();
  }
  _timeDown(ev: PointerEvent, which: "start" | "end"): void {
    const f = this._form;
    if (!f) return;
    this._dragBaseVal = f[which] ?? this._nowLocal();
    this._down(ev, 0);
  }
  _timeMove(ev: PointerEvent, which: "start" | "end"): void {
    const f = this._form;
    const steps = this._steps(ev, 6);
    if (!f || steps == null) return;
    f[which] = addMinutes(this._dragBaseVal, steps * TIME_STEP);
    this.requestUpdate();
  }
  _timeUp(which: "start" | "end", tap = true): void {
    this._up(which, tap, () => this._timeChanged(which));
  }
  _editKey(ev: KeyboardEvent, field: Editable): void {
    if (ev.key === "Enter" || ev.key === " ") (ev.preventDefault(), this._startEdit(field));
  }
  _startEdit(field: Editable): void {
    this._edit = field;
    this.requestUpdate();
    void this.updateComplete.then(() => {
      const input = this.shadowRoot?.querySelector<HTMLInputElement>(".valedit");
      input?.focus();
      input?.select();
    });
  }
  /** Apply a typed value (change, Enter or leaving the field); an empty or unreadable one keeps the old. */
  _commit(field: Editable, value: string): void {
    const f = this._form;
    if (this._edit !== field) return; // already closed (change and blur both land here)
    this._edit = null;
    if (!f) return;
    if (field === "amount") {
      const n = Number(value.trim().replace(",", "."));
      if (value.trim() && Number.isFinite(n)) this._amountTo(Math.round(n));
    } else if (field === "dur") {
      const n = parseDuration(value);
      if (n != null) ((f.dur = Math.max(0, n)), this._durChanged());
    } else if (parseClock(value)) {
      f[field] = withTime(f[field] ?? this._nowLocal(), parseClock(value)!);
      this._timeChanged(field);
    }
    this.requestUpdate();
  }
  _cancelEdit(): void {
    this._edit = null;
    this.requestUpdate();
  }
  /** The typed input that stands in for a drag field while it is edited. */
  _editInput(field: Editable, label: string, value: string, attrs: { type: string; mode?: string; cls?: string }): TemplateResult {
    const val = (e: Event) => (e.target as HTMLInputElement).value;
    return html`<input class="valedit ${attrs.cls ?? ""}" type=${attrs.type} inputmode=${attrs.mode ?? nothing} aria-label=${label}
      .value=${value} @change=${(e: Event) => this._commit(field, val(e))} @blur=${(e: Event) => this._commit(field, val(e))}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === "Enter") (e.preventDefault(), this._commit(field, val(e)));
        else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), this._cancelEdit());
      }} />`;
  }
  /** Keep the start and end in step after the duration changed: the end moves, or the start when the end is fixed. */
  _durChanged(): void {
    const f = this._form;
    if (!f) return;
    if (f.endFixed && f.end) f.start = addMinutes(f.end, -f.dur);
    else f.end = addMinutes(f.start, f.dur);
    this.requestUpdate();
  }
  /** Keep the session's end and duration in step after its start or end moved. */
  _timeChanged(which: "start" | "end"): void {
    const f = this._form;
    if (!f) return;
    if (f.spanMode === "duration" && which === "start" && f.endFixed && f.end) f.dur = Math.max(0, minutesBetween(f.start, f.end) ?? 0);
    else if (f.spanMode === "duration" && which === "start") f.end = addMinutes(f.start, f.dur);
    else if (which !== "start" && f.spanMode === "end" && f.end) f.dur = Math.max(0, minutesBetween(f.start, f.end) ?? 0);
    this.requestUpdate();
  }
  _durDown(ev: PointerEvent): void {
    if (this._form) this._down(ev, this._form.dur);
  }
  _durMove(ev: PointerEvent): void {
    const f = this._form;
    const steps = this._steps(ev, 6);
    if (!f || !this._drag || steps == null) return;
    f.dur = Math.max(0, this._drag.start + steps * TIME_STEP);
    this._durChanged(); // live, so the moving start (or end) shows while dragging
  }
  _durUp(tap = true): void {
    this._up("dur", tap, () => this._durChanged());
  }
  _amountDown(ev: PointerEvent): void {
    if (this._form) this._down(ev, this._form.amount);
  }
  _amountMove(ev: PointerEvent): void {
    const steps = this._steps(ev, 8);
    if (!this._drag || steps == null) return;
    this._amountTo(this._drag.start + steps * AMOUNT_STEP);
  }
  _amountUp(tap = true): void {
    this._up("amount", tap, () => undefined);
  }

  // calendar
  _openCal(ev: Event, field: "start" | "end"): void {
    ev.stopPropagation();
    const target = ev.currentTarget as HTMLElement;
    const sheet = this.shadowRoot!.querySelector<HTMLElement>(".sheet")!;
    const x = target.getBoundingClientRect().left - sheet.getBoundingClientRect().left;
    this._cal = this._cal?.field === field ? null : { field, month: `${datePart(this._fieldVal(field)).slice(0, 7)}-01`, x };
    this.requestUpdate();
  }
  _fieldVal(field: "start" | "end"): string {
    const f = this._form!;
    return (field === "start" ? f.start : f.end) ?? this._nowLocal();
  }
  _calMonth(step: number): void {
    if (this._cal) ((this._cal.month = `${addMonths(this._cal.month.slice(0, 7), step)}-01`), this.requestUpdate());
  }
  _pickDay(date: string): void {
    const f = this._form;
    const cal = this._cal;
    if (!f || !cal) return;
    f[cal.field] = withDate(this._fieldVal(cal.field), date);
    if (cal.field === "start" || cal.field === "end") this._timeChanged(cal.field);
    this._cal = null;
    this.requestUpdate();
  }

  // MARK: render

  render(): TemplateResult | typeof nothing {
    if (this._form) return this._sheet(this._form);
    return this._choose ? this._chooser(this._choose) : nothing;
  }

  _frame(cls: string, label: string, body: TemplateResult): TemplateResult {
    // A dialog that was replaced can still tell that it closed.
    const now = (run: (ev: Event) => void) => (ev: Event) => (ev.currentTarget as Element).isConnected && run(ev);
    const lifted = (): void => void setTimeout(() => (this._touch = false)); // after the sheet has decided
    return html`${keyed(this._key, html`<ha-adaptive-dialog without-header .accessibleLabel=${label} .open=${this._open}
      @wa-hide=${now((ev) => this._hide(ev))} @closed=${now(() => this._closed())}
      @keydown=${escape} @touchmove=${() => (this._touch = true)} @touchend=${lifted} @touchcancel=${lifted}>
      <div class="sheet ${cls}">${body}</div></ha-adaptive-dialog>`)}`;
  }

  _head(lead: TemplateResult | typeof nothing, title: string, sub?: string): TemplateResult {
    return html`<div class="shead">${lead}<h3>${title}${sub ? html`<span class="ssub">${sub}</span>` : nothing}</h3>
      <button class="x" aria-label="Close" @click=${() => this._asks() || this._close()}>${icon(mdiClose)}</button></div>`;
  }

  /** What to add. */
  _chooser(req: AddRequest): TemplateResult {
    const kinds = ADD.filter((k) => k.kind !== "feeding" || this.ctx?.baby?.settings?.breastfeeding !== false);
    const other = req.day && req.day !== datePart(this._nowLocal()) ? day(req.day, this._lang, { weekday: "long", day: "numeric", month: "long" }) : "";
    return this._frame("choose", "Add", html`${this._head(nothing, "Add", other)}
      <div class="kinds">${kinds.map(({ kind, label }) => html`<button class="kind" data-kind=${kind}
        @click=${() => this.open({ kind, mode: "add", day: req.day })}>${dot(TINT[kind], ICON[kind])}${label}</button>`)}</div>`);
  }

  _sheet(f: Form): TemplateResult {
    const isSession = SESSIONS.includes(f.kind);
    let primary: TemplateResult | typeof nothing = nothing;
    if (f.kind === "bottle") primary = this._amountBlock(f);
    else if (f.kind === "feeding") primary = this._pairBlock(f, "Which side?", [["left", "Left"], ["right", "Right"]]);
    else if (f.kind === "diaper") primary = this._pairBlock(f, "What was in it?", [["wet", "Wet"], ["pooped", "Poopy"]]);
    else if (f.kind === "comment" || f.kind === "photo") primary = this._journalBlock(f);

    const timing = isSession ? this._sessionBlock(f) : this._whenField(f);
    const timingShown = !f.quick || f.endFixed || this._shownMore; // a late start: the duration is the question
    const canNote = f.kind !== "comment" && f.kind !== "photo";
    const moreBtn = !this._shownMore && canNote
      ? html`<button class="more-btn" @click=${() => this._set2({ _shownMore: true })}>${icon(mdiPlus)}${timingShown ? "Add a note" : "Times and note"}</button>`
      : nothing;

    // It came back after a failure, and another baby is shown since.
    const other = this.ctx && f.ctx.babyId !== this.ctx.babyId ? `For ${f.ctx.baby?.name ?? "another baby"}` : "";
    return this._frame(`t-${TINT[f.kind]}`, f.title, html`
      ${this._head(dot(TINT[f.kind], ICON[f.kind]), f.title, [other, f.subtitle].filter(Boolean).join(", "))}
      ${primary}
      ${timingShown ? timing : nothing}
      ${moreBtn}
      ${canNote && this._shownMore ? this._noteField(f) : nothing}
      ${f.error ? html`<div class="err" role="alert">${f.error}</div>` : nothing}
      ${this._confirm ? this._confirmHtml(f) : this._acts(f)}
      ${this._cal ? this._calendar() : nothing}`);
  }

  _shownMore = false;
  _set2(patch: Record<string, unknown>): void {
    Object.assign(this, patch);
    this.requestUpdate();
  }

  _amountBlock(f: Form): TemplateResult {
    const none = this._noAmount(f);
    const picks = this._amounts?.length ? topValues(this._amounts, 4) : [];
    return html`
      <div class="amt">
        <button class="step" aria-label="Less" @click=${() => this._amountTo(f.amount - AMOUNT_STEP)}>${icon(mdiMinus)}</button>
        ${this._edit === "amount"
          ? html`<span class="num">${this._editInput("amount", "Amount in millilitres", none ? "" : String(f.amount), { type: "number", mode: "numeric", cls: "amountedit" })}<small>mL</small></span>`
          : html`<span class="num" role="spinbutton" tabindex="0" aria-label="Amount in millilitres"
              aria-valuenow=${none ? nothing : f.amount} aria-valuetext=${none ? "not logged" : `${f.amount} mL`}
              title="Drag to adjust, tap to type" @touchstart=${own}
              @pointerdown=${(e: PointerEvent) => this._amountDown(e)} @pointermove=${(e: PointerEvent) => this._amountMove(e)}
              @pointerup=${() => this._amountUp()} @pointercancel=${() => this._amountUp(false)}
              @keydown=${(e: KeyboardEvent) => this._amountKey(e)}>${none ? "–" : f.amount}<small>mL</small></span>`}
        <button class="step" aria-label="More" @click=${() => this._amountTo(f.amount + AMOUNT_STEP)}>${icon(mdiPlus)}</button>
      </div>
      ${picks.length
        ? html`<div class="field"><div class="flabel">Usual amounts</div>
            <div class="picks">${picks.map((v) => html`<button class="pick ${v === f.amount && !none ? "on" : ""}" aria-pressed=${String(v === f.amount && !none)} @click=${() => this._amountTo(v)}>${v}</button>`)}</div></div>`
        : nothing}`;
  }
  _amountKey(ev: KeyboardEvent): void {
    if (!this._form) return;
    if (ev.key === "Enter" || ev.key === " ") this._editKey(ev, "amount");
    else if (ev.key === "ArrowUp") (ev.preventDefault(), this._amountTo(this._form.amount + AMOUNT_STEP));
    else if (ev.key === "ArrowDown") (ev.preventDefault(), this._amountTo(this._form.amount - AMOUNT_STEP));
  }

  _pairBlock(f: Form, label: string, opts: [keyof Pick<Form, "left" | "right" | "wet" | "pooped">, string][]): TemplateResult {
    return html`<div class="field"><div class="flabel">${label}</div>
      <div class="pair">${opts.map(([key, txt]) => html`<button class="big-toggle ${key === "pooped" ? "t-poopy" : ""} ${f[key] ? "on" : ""}"
        aria-pressed=${String(!!f[key])} @click=${() => this._toggle(key)}>${key === "wet" || key === "pooped" ? icon(ICON[key === "wet" ? "wet" : "poopy"]) : nothing}${txt}</button>`)}</div></div>`;
  }

  _sessionBlock(f: Form): TemplateResult {
    const running = f.end == null;
    const seg = html`<div class="seg">
      <button class="segbtn ${f.spanMode === "end" ? "on" : ""}" @click=${() => this._span("end")}>End time</button>
      <button class="segbtn ${f.spanMode === "duration" ? "on" : ""}" @click=${() => this._span("duration")}>Duration</button></div>`;
    const toggle = f.spanMode === "end"
      ? html`<button class="endtoggle ${running ? "now" : ""}" title=${running ? "Set end to now" : "Still running (clear end)"}
          @click=${() => this._toggleEnd()}>${running ? "now" : icon(mdiClose)}</button>`
      : nothing;
    let second: TemplateResult;
    if (f.spanMode === "end") {
      second = html`<div class="dtrow ${running ? "running" : ""}">${this._dateField(f, "end")}${this._timeField(f, "end")}</div>`;
    } else if (this._edit === "dur") {
      second = this._editInput("dur", "Duration", durationText(f.dur), { type: "text", cls: "timefield dur" });
    } else {
      second = html`<div class="timefield dur" role="spinbutton" tabindex="0" aria-label="Duration" title="Drag to adjust, tap to type" @touchstart=${own}
        @pointerdown=${(e: PointerEvent) => this._durDown(e)} @pointermove=${(e: PointerEvent) => this._durMove(e)}
        @pointerup=${() => this._durUp()} @pointercancel=${() => this._durUp(false)}
        @keydown=${(e: KeyboardEvent) => this._editKey(e, "dur")}>${durationText(f.dur)}</div>`;
    }
    return html`
      <div class="field"><div class="flabel">Start</div>
        <div class="dtrow">${this._dateField(f, "start")}${this._timeField(f, "start")}</div></div>
      <div class="field"><div class="segrow">${seg}${toggle}</div>${second}</div>`;
  }

  _whenField(f: Form): TemplateResult {
    return html`<div class="field"><div class="flabel">When</div>
      <div class="dtrow">${this._dateField(f, "start")}${this._timeField(f, "start")}</div></div>`;
  }

  _dateField(f: Form, which: "start" | "end"): TemplateResult {
    const v = (which === "start" ? f.start : f.end) ?? this._nowLocal();
    return html`<button class="timefield datefield" @click=${(e: Event) => this._openCal(e, which)}
      aria-label=${which === "start" ? "Start date" : "End date"}>${day(datePart(v), this._lang, { weekday: "short", day: "numeric", month: "short" })}</button>`;
  }
  _timeField(f: Form, which: "start" | "end"): TemplateResult {
    const v = (which === "start" ? f.start : f.end) ?? this._nowLocal();
    const label = which === "start" ? "Start time" : "End time";
    // A text field, not <input type="time">: the Home Assistant Mac app (Catalyst) crashes opening its
    // iOS wheel picker (UIPickerView is unsupported on Mac). The numeric keypad has no ":", so "1330" works too.
    if (this._edit === which) return this._editInput(which, label, timePart(v), { type: "text", mode: "numeric", cls: "timefield" });
    return html`<div class="timefield" role="spinbutton" tabindex="0" aria-label=${label}
      title="Drag to adjust, tap to type" @touchstart=${own}
      @pointerdown=${(e: PointerEvent) => this._timeDown(e, which)} @pointermove=${(e: PointerEvent) => this._timeMove(e, which)}
      @pointerup=${() => this._timeUp(which)} @pointercancel=${() => this._timeUp(which, false)}
      @keydown=${(e: KeyboardEvent) => this._editKey(e, which)}>${timePart(v)}</div>`;
  }

  _journalBlock(f: Form): TemplateResult {
    const canPhotos = f.mode === "add" && f.kind === "comment";
    return html`
      <div class="field"><div class="flabel">${f.kind === "photo" ? "Caption" : "Note"}</div>
        <wa-textarea class="note" resize="auto" rows="2" placeholder=${f.kind === "photo" ? "Caption" : "Write about the day…"}
          .value=${f.text} ?disabled=${f.saving} @input=${(e: Event) => this._set({ text: (e.target as HTMLTextAreaElement).value })}></wa-textarea></div>
      ${canPhotos
        ? html`<div class="field"><div class="flabel">Photos</div>
            <div class="photos">
              ${f.photos.map((p) => html`<div class="photo-tile">${icon(mdiImageOutline)}<img src=${p.src} alt=${p.file.name}
                @error=${(e: Event) => ((e.target as HTMLElement).hidden = true)} />
                <button class="rm" aria-label="Remove ${p.file.name}" ?disabled=${f.saving} @click=${() => this._removePhoto(f, p)}>${icon(mdiClose)}</button></div>`)}
              <button class="photo-add" ?disabled=${f.saving} @click=${() => this.shadowRoot?.querySelector<HTMLInputElement>("#files")?.click()}>${icon(mdiImageOutline)}Add</button>
            </div>
            <input type="file" id="files" accept="image/*,video/*,.heic,.heif,.mov,.mp4" multiple hidden @change=${(e: Event) => {
              const input = e.target as HTMLInputElement;
              this._pick(f, [...(input.files ?? [])]);
              input.value = "";
            }} />
            ${f.uploading ? html`<div class="uploading">${spinner()} Adding ${f.uploading} item${f.uploading === 1 ? "" : "s"}…</div>` : nothing}</div>`
        : nothing}`;
  }

  /** Keep picked photos and videos until Save. */
  _pick(f: Form, files: File[]): void {
    if (f.saving) return; // picked before Save, chosen after it
    const media = mediaFiles(files);
    f.photos = [...f.photos, ...media.map((file) => ({ id: newId(), file, src: URL.createObjectURL(file) }))];
    f.error = files.length && !media.length ? "Only images and videos can be added." : null;
    this.requestUpdate();
  }
  _removePhoto(f: Form, photo: Photo): void {
    if (f.saving) return;
    URL.revokeObjectURL(photo.src);
    f.photos = f.photos.filter((p) => p !== photo);
    this.requestUpdate();
  }

  /** Add the picked photos, the text as their caption; the ones that failed stay, with the reason. */
  async _addPhotos(f: Form): Promise<void> {
    f.saving = true;
    f.error = null;
    f.uploading = f.photos.length;
    this.requestUpdate();
    const errors: string[] = [];
    const caption = f.text.trim();
    const all = f.photos;
    for (const p of all) {
      const err = await uploadPhoto(f.ctx, p.file, { caption, defaultAt: f.start, id: p.id, before: p.at });
      if (err) (errors.push(err), (p.at ??= f.start));
      else {
        URL.revokeObjectURL(p.src);
        f.photos = f.photos.filter((x) => x !== p);
        f.captioned = caption;
      }
      f.uploading -= 1;
      this.requestUpdate();
    }
    if (f.photos.length < all.length) this._changed();
    if (errors.length) this._fail(f, errors.join(" · "));
    else this._done(f);
  }

  _noteField(f: Form): TemplateResult {
    return html`<div class="field"><div class="flabel">Note</div>
      <wa-textarea class="note" resize="auto" rows="1" placeholder="Anything to remember…"
        .value=${f.text} @input=${(e: Event) => this._set({ text: (e.target as HTMLTextAreaElement).value })}></wa-textarea></div>`;
  }

  _acts(f: Form): TemplateResult {
    const saveLabel = f.kind === "bottle" && f.quick ? "Save feed" : f.mode === "edit" ? "Save" : "Add";
    return html`<div class="acts">
      ${f.mode === "edit"
        ? html`<button class="trash" aria-label="Delete" title="Delete" @click=${() => this._set2({ _confirm: "delete" })}>${icon(mdiTrashCanOutline)}</button>`
        : nothing}
      <ha-button class="btn primary save" ?loading=${f.saving} ?disabled=${f.saving} @click=${() => void this._save()}>${saveLabel}</ha-button>
    </div>`;
  }

  _confirmHtml(f: Form): TemplateResult {
    if (this._confirm === "discard") {
      const what = f.mode === "edit" ? "your changes" : f.photos.length && !f.text.trim() ? "the photos" : "this note";
      return html`<div class="confirm" role="alert">
        <span class="ctext">Discard ${what}?</span>
        <ha-button class="btn keep" appearance="outlined" @click=${() => this._set2({ _confirm: null })}>Keep</ha-button>
        <ha-button class="btn danger" variant="danger" @click=${() => this._close()}>Discard</ha-button>
      </div>`;
    }
    return html`<div class="confirm">
      <span class="ctext">Delete this entry?${f.kind === "photo" ? "" : " It can be undone."}</span>
      <ha-button class="btn" appearance="outlined" @click=${() => this._set2({ _confirm: null })}>Keep</ha-button>
      <ha-button class="btn danger" variant="danger" ?loading=${f.saving} @click=${() => void this._delete()}>Delete</ha-button>
    </div>`;
  }

  _closeCal(): void {
    this._cal = null;
    this.requestUpdate();
  }

  _calendar(): TemplateResult {
    const cal = this._cal!;
    const first = cal.month;
    const ym = first.slice(0, 7);
    const sel = datePart(this._fieldVal(cal.field));
    const days = Number(addDays(`${addMonths(ym, 1)}-01`, -1).slice(8, 10));
    const lead = weekday(first); // Monday first
    const names = Array.from({ length: 7 }, (_, i) => html`<span class="caln">${day(addDays("2024-01-01", i), this._lang, { weekday: "narrow" })}</span>`);
    const cells = Array.from({ length: days }, (_, i) => {
      const d = addDays(first, i);
      return html`<button class="cald ${d === sel ? "on" : ""}" @click=${(e: Event) => (e.stopPropagation(), this._pickDay(d))}>${i + 1}</button>`;
    });
    return html`<div class="cal" @click=${(e: Event) => e.stopPropagation()}>
      <div class="calhead">
        <ha-icon-button class="iconbtn" .path=${mdiChevronLeft} label="Previous month" @click=${() => this._calMonth(-1)}></ha-icon-button>
        <b>${day(first, this._lang, { month: "long", year: "numeric" })}</b>
        <ha-icon-button class="iconbtn" .path=${mdiChevronRight} label="Next month" @click=${() => this._calMonth(1)}></ha-icon-button>
      </div>
      <div class="calgrid">${names}${Array.from({ length: lead }, () => html`<span></span>`)}${cells}</div>
    </div>`;
  }

  static styles = [
    baseStyles,
    sheetStyles,
    css`
      :host {
        display: contents;
      }
      .kinds {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }
      .kind {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 60px;
        padding: 10px 12px;
        border: 1px solid var(--divider-color);
        border-radius: 12px;
        background: none;
        color: inherit;
        font: inherit;
        font-size: var(--f2);
        text-align: left;
        cursor: pointer;
      }
      .kind:first-child {
        grid-column: 1 / -1;
      }
      .kind:hover {
        background: var(--secondary-background-color);
      }
      .field {
        display: grid;
        gap: 6px;
      }
      .flabel {
        font-size: var(--f1);
        color: var(--secondary-text-color);
        min-height: 16px;
      }
      .amt {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .amt .step {
        display: grid;
        place-items: center;
        flex: none;
        border: 0;
        background: color-mix(in srgb, var(--tint) 20%, var(--card-background-color));
        color: var(--tint-text);
        width: 60px;
        height: 60px;
        border-radius: 50%;
        cursor: pointer;
        touch-action: manipulation;
      }
      .num {
        font-size: 48px;
        line-height: 1.15;
        font-weight: 700;
        white-space: nowrap;
        cursor: ns-resize;
        touch-action: none;
        user-select: none;
        text-align: center;
        font-variant-numeric: tabular-nums;
        outline: none;
      }
      .num:focus-visible {
        box-shadow: 0 0 0 2px var(--primary-color);
        border-radius: 8px;
      }
      .num small {
        font-size: max(15px, 0.32em);
        font-weight: 500;
        color: var(--secondary-text-color);
        margin-left: 6px;
      }
      .picks {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 8px;
      }
      .pick {
        border: 1px solid var(--divider-color);
        background: var(--card-background-color);
        color: var(--primary-text-color);
        border-radius: 12px;
        min-height: 48px;
        padding: 0;
        font: inherit;
        font-size: calc(var(--f2) + 1px);
        font-weight: 500;
        cursor: pointer;
      }
      .pick:hover {
        border-color: var(--tint);
      }
      .pick.on {
        border-color: var(--tint-text);
        box-shadow: inset 0 0 0 1px var(--tint-text);
        color: var(--tint-text);
      }
      .pair {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }
      .big-toggle {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-height: 64px;
        border: 2px solid var(--divider-color);
        background: var(--card-background-color);
        color: var(--primary-text-color);
        border-radius: 12px;
        padding: 0 10px;
        font: inherit;
        font-size: calc(var(--f2) + 1px);
        font-weight: 500;
        cursor: pointer;
      }
      .big-toggle.on {
        border-color: var(--tint-text);
        color: var(--tint-text);
        background: color-mix(in srgb, var(--tint) 20%, var(--card-background-color));
      }
      .dtrow {
        display: grid;
        grid-template-columns: 1.3fr 1fr;
        gap: 10px;
      }
      .dtrow.running .timefield {
        opacity: 0.5;
        font-style: italic;
      }
      .timefield {
        position: relative;
        border: 1px solid var(--divider-color);
        border-radius: 12px;
        background: var(--secondary-background-color);
        padding: 13px 8px;
        text-align: center;
        font-size: 19px;
        font-weight: 600;
        cursor: ns-resize;
        touch-action: none;
        user-select: none;
        font-variant-numeric: tabular-nums;
        color: var(--primary-text-color);
        outline: none;
      }
      .timefield::after {
        content: "⇅";
        position: absolute;
        top: 3px;
        right: 5px;
        font-size: 10px;
        color: var(--secondary-text-color);
        opacity: 0.55;
      }
      .timefield:focus-visible {
        box-shadow: 0 0 0 2px var(--primary-color);
      }
      .valedit {
        box-sizing: border-box;
        margin: 0;
        font-family: inherit;
        line-height: normal;
        cursor: text;
        touch-action: auto;
        user-select: auto;
        color-scheme: light dark;
      }
      .valedit.timefield {
        width: 100%;
        box-shadow: 0 0 0 2px var(--primary-color);
      }
      .amountedit {
        width: 4.5ch;
        padding: 0 4px;
        font-size: inherit;
        font-weight: inherit;
        text-align: center;
        font-variant-numeric: tabular-nums;
        color: var(--primary-text-color);
        background: var(--secondary-background-color);
        border: none;
        border-radius: 8px;
        outline: none;
        box-shadow: 0 0 0 2px var(--primary-color);
        -moz-appearance: textfield;
      }
      .amountedit::-webkit-inner-spin-button,
      .amountedit::-webkit-outer-spin-button {
        -webkit-appearance: none;
        margin: 0;
      }
      .datefield {
        cursor: pointer;
        white-space: nowrap;
        font-family: inherit;
      }
      .datefield::after {
        content: "▾";
        font-size: 11px;
        opacity: 0.6;
      }
      .segrow {
        display: grid;
        grid-template-columns: 1fr auto;
        align-items: center;
        gap: 10px;
      }
      .seg {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 4px;
        width: 220px;
        background: var(--secondary-background-color);
        border-radius: 10px;
        padding: 3px;
      }
      .segbtn {
        border: 0;
        background: none;
        color: var(--secondary-text-color);
        font: inherit;
        font-size: var(--f1);
        font-weight: 500;
        padding: 7px 0;
        border-radius: 8px;
        cursor: pointer;
      }
      .segbtn.on {
        background: var(--card-background-color);
        color: var(--primary-text-color);
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
      }
      .endtoggle {
        height: 34px;
        min-width: 34px;
        padding: 0 10px;
        border-radius: 10px;
        border: 1px solid var(--divider-color);
        background: var(--card-background-color);
        color: var(--secondary-text-color);
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        font: inherit;
        font-size: 13px;
        font-weight: 600;
      }
      .endtoggle svg {
        width: 16px;
        height: 16px;
        fill: currentColor;
      }
      .endtoggle.now {
        background: var(--tint-text);
        border-color: var(--tint-text);
        color: var(--card-background-color);
      }
      .dur {
        grid-column: 1 / -1;
      }
      .note {
        width: 100%;
      }
      .note::part(textarea) {
        font-size: 16px; /* smaller, Safari on iOS zooms in, and then nothing keeps clear of the keyboard */
        max-height: 260px;
      }
      .photos {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 8px;
      }
      .photo-tile {
        aspect-ratio: 1;
        border-radius: 12px;
        overflow: hidden;
        position: relative;
        background: var(--secondary-background-color);
        color: var(--secondary-text-color);
      }
      .photo-tile > .icon {
        position: absolute;
        inset: 0;
        margin: auto;
      }
      .photo-tile img[hidden] {
        display: none;
      }
      .photo-tile img {
        position: relative;
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .photo-tile .rm {
        position: absolute;
        top: 4px;
        right: 4px;
        width: 32px;
        height: 32px;
        padding: 0;
        border-radius: 50%;
        border: 0;
        background: rgba(0, 0, 0, 0.55);
        color: #fff;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .photo-tile .rm svg {
        width: 18px;
        height: 18px;
      }
      .photo-add {
        aspect-ratio: 1;
        border: 2px dashed var(--divider-color);
        border-radius: 12px;
        background: var(--card-background-color);
        color: var(--secondary-text-color);
        cursor: pointer;
        display: grid;
        justify-items: center;
        align-content: center;
        gap: 4px;
        font: inherit;
        font-size: var(--f1);
      }
      .uploading {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: var(--f1);
        color: var(--secondary-text-color);
      }
      .more-btn {
        justify-self: start;
        display: flex;
        align-items: center;
        gap: 6px;
        margin: -6px 0 -6px -8px;
        padding: 10px 12px 10px 8px;
        border: 0;
        border-radius: 20px;
        background: none;
        color: var(--primary-color);
        font: inherit;
        font-size: var(--f2);
        font-weight: 500;
        cursor: pointer;
      }
      .more-btn:hover {
        background: color-mix(in srgb, var(--primary-color) 10%, transparent);
      }
      .more-btn .icon {
        width: 20px;
        height: 20px;
      }
      .err {
        color: var(--error-color, #db4437);
        font-size: var(--f2);
      }
      .acts {
        display: flex;
        gap: 10px;
      }
      .trash {
        border: 1px solid var(--divider-color);
        background: var(--card-background-color);
        flex: none;
        width: 52px;
        height: 52px;
        padding: 0;
        border-radius: 12px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        color: var(--secondary-text-color);
      }
      .trash:hover {
        border-color: var(--error-color, #db4437);
        color: var(--error-color, #db4437);
      }
      .btn {
        --ha-button-height: 46px;
      }
      .save {
        --ha-button-height: 52px;
        --ha-font-size-m: calc(var(--f2) + 1px);
        flex: 1;
      }
      .confirm {
        display: grid;
        grid-template-columns: 1fr auto auto;
        align-items: center;
        gap: 10px;
        padding: 12px;
        border-radius: 12px;
        background: color-mix(in srgb, var(--error-color, #db4437) 8%, var(--card-background-color));
        border: 1px solid color-mix(in srgb, var(--error-color, #db4437) 30%, var(--divider-color));
      }
      .ctext {
        font-size: var(--f2);
      }
      .cal {
        position: absolute;
        z-index: 12;
        width: 252px;
        box-sizing: border-box;
        background: var(--card-background-color);
        border: 1px solid var(--divider-color);
        border-radius: 14px;
        box-shadow: 0 10px 34px rgba(0, 0, 0, 0.22);
        padding: 10px 12px;
      }
      .calhead {
        display: grid;
        grid-template-columns: 32px 1fr 32px;
        align-items: center;
        margin-bottom: 6px;
      }
      .calhead b {
        text-align: center;
        font-size: 14px;
        font-weight: 600;
      }
      .calhead .iconbtn {
        --icon-button-size: 32px;
        --icon-size: 20px;
      }
      .calgrid {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 2px;
        text-align: center;
      }
      .caln {
        font-size: var(--f1);
        color: var(--secondary-text-color);
        padding: 4px 0;
      }
      .cald {
        border: 0;
        background: none;
        color: var(--primary-text-color);
        font: inherit;
        font-size: calc(var(--f2) - 1px);
        height: 34px;
        border-radius: 8px;
        cursor: pointer;
      }
      .cald:hover {
        background: var(--secondary-background-color);
      }
      .cald.on {
        background: var(--tint-text);
        color: var(--card-background-color);
        font-weight: 600;
      }
      /* The Large text setting (phones). */
      @media (max-width: 870px) {
        :host([large-text]) .num {
          font-size: 68px;
        }
        :host([large-text]) .timefield {
          font-size: 21px;
        }
      }
    `,
  ];
}

if (!customElements.get("junior-entry-sheet")) customElements.define("junior-entry-sheet", JuniorEntrySheet);

declare global {
  interface HTMLElementTagNameMap {
    "junior-entry-sheet": JuniorEntrySheet;
  }
}
