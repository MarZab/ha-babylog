// <junior-entry-sheet>: the one editor for every kind of log entry — bottle, breast, sleep,
// diaper and journal (a note, with photos) — for both adding and editing, used everywhere in the
// panel. A bottom sheet on phones, a centred modal on desktop.
//
// It is opened by a bubbling `entry-edit` event (openEntry() builds it), caught by the tab that
// owns the sheet (day-tab, journal-tab); the tab passes it on with `el.open(request)`. After a
// write it fires `journal-changed` so the tab reloads.
//
// Controls (all on one grid, no loose text):
// - amount: a big drag-to-adjust mL number with the 30-day most-common amounts as first-tap picks
//   (they vanish once a value is chosen); sleep/feed sessions: a Start row and an End-time | Duration
//   toggle, every time field drag-to-adjust (5-min steps), the end's "now" button clears to running;
//   a tap on the amount, a time or the duration (or Enter / Space) opens it for typing instead;
//   stopping a session under a minute after its start (started late) shows the Duration, end fixed
//   at now, so the duration sets the start;
// - the date is a field that pops a small calendar; breast = L/R tiles, diaper = Wet/Poopy tiles;
// - "When" (point events) is a date + time pair; a note folds under "More"; Delete (edit) sits in
//   the footer with a confirm, then a toast to undo (the server soft-deletes).

import {
  mdiBabyBottleOutline, mdiChevronLeft, mdiChevronRight, mdiClose, mdiEmoticonPoopOutline,
  mdiImageOutline, mdiMotherHeart, mdiNoteTextOutline, mdiPlus, mdiTrashCanOutline, mdiWater, mdiWeatherNight,
} from "@mdi/js";
import { css, html, LitElement, nothing, type PropertyValues, type SVGTemplateResult, svg, type TemplateResult } from "lit";

import { addDays, addMonths, weekday } from "../kit/dates.js";
import "../kit/ha/button.js";
import { baseStyles, C, day, errMsg, HA, hm, spinner } from "./common.js";
import {
  addMinutes, durationText, type EntryForm, KINDS, local, minutesBetween, parseDuration, payload, uploadPhoto,
} from "./journal.js";
import { mode, topValues } from "./quicklog.js";
import type { EntryRequest } from "./entry-open.js";
import type { Ctx, Entry, EntryKind } from "./types.js";

const SESSIONS: EntryKind[] = ["sleep", "feeding", "bottle"];
const FEED_KINDS: EntryKind[] = ["bottle", "feeding"];
const AMOUNT_STEP = 10;
const AMOUNT_MAX = 2000;
const TIME_STEP = 5; // minutes per drag step on a time / duration field
const DEFAULT_AMOUNT = 120;
const DEFAULT_DUR = 15;
const TOAST_MS = 6000;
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
}

const icon = (path: string): SVGTemplateResult => svg`<svg viewBox="0 0 24 24"><path d=${path}/></svg>`;
const KIND_ICON: Record<string, string> = {
  bottle: mdiBabyBottleOutline, feeding: mdiMotherHeart, sleep: mdiWeatherNight,
  diaper: mdiWater, comment: mdiNoteTextOutline, photo: mdiImageOutline,
};

export class JuniorEntrySheet extends LitElement {
  static properties = { ctx: { attribute: false } };
  declare ctx?: Ctx;

  _form: Form | null = null;
  _shown = false; // drives the slide-in transition
  _confirm = false; // the delete confirm is showing
  _cal: { field: "start" | "end"; month: string; x: number } | null = null; // the open calendar
  _amounts: number[] | null = null; // 30-day bottle amounts (picks + default), fetched on open
  _durations: Record<string, number[]> = {}; // recent session lengths per kind (median default)
  _photos: { src: string; busy?: boolean }[] = []; // journal-add thumbnails
  _uploading = 0;
  _toast: { text: string; undo: () => void } | null = null;
  _toastTimer?: ReturnType<typeof setTimeout>;
  _drag: { startY: number; start: number } | null = null; // active time/number drag

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this._toastTimer) clearTimeout(this._toastTimer);
  }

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

  /** Open the sheet for a request (from the `entry-edit` event). */
  open(req: EntryRequest): void {
    const tz = this._tz;
    const e = req.entry;
    const session = SESSIONS.includes(req.kind);
    const start = e?.at ? local(e.at, tz) : req.day && req.day !== datePart(this._nowLocal()) ? `${req.day}T12:00` : this._nowLocal();
    let end: string | null = e?.end ? local(e.end, tz) : null;
    // Stopped within a minute of its start: it was started late, so ask how long it really ran
    // (the duration, end fixed at now) instead of an end time.
    const late = session && !!req.endNow && !!e?.at && !e.end && Date.now() - new Date(e.at).getTime() < LATE_START_MS;
    if (session && req.endNow && !end) end = this._nowLocal();
    const dur = late ? DEFAULT_DUR : end ? Math.max(0, minutesBetween(start, end) ?? 0) : DEFAULT_DUR;
    this._form = {
      kind: req.kind, mode: req.mode, id: e?.id, quick: !!req.quick,
      title: req.title ?? `${req.mode === "add" ? "New" : "Edit"} ${KINDS[req.kind].label.toLowerCase()}`,
      subtitle: req.subtitle,
      start: late && end ? addMinutes(end, -dur) : start, end,
      spanMode: late || (req.mode === "add" && session && req.kind !== "sleep") ? "duration" : "end",
      endFixed: late,
      dur, amount: e?.amount_ml ?? DEFAULT_AMOUNT, amountSet: e?.amount_ml != null,
      left: !!e?.left_breast, right: !!e?.right_breast, wet: e?.wet ?? true, pooped: !!e?.pooped,
      text: e?.text ?? "", saving: false, error: null,
    };
    this._confirm = false;
    this._cal = null;
    this._photos = [];
    this._uploading = 0;
    this._shown = false;
    this._shownMore = false;
    this.requestUpdate();
    // Fetch the history that seeds amounts / durations, then apply the defaults.
    if (FEED_KINDS.includes(req.kind) || late) void this._loadHistory(req.kind);
  }

  _close(): void {
    this._shown = false;
    this.requestUpdate();
    setTimeout(() => {
      this._form = null;
      this._cal = null;
      this.requestUpdate();
    }, 220);
  }

  protected updated(): void {
    if (this._form && !this._shown) {
      // next frame, so the transition runs
      requestAnimationFrame(() => {
        this._shown = true;
        this.requestUpdate();
      });
    }
    // keep the calendar popover inside the sheet
    const calEl = this.shadowRoot?.querySelector<HTMLElement>(".cal");
    if (calEl && this._cal) {
      const host = this.shadowRoot!.querySelector<HTMLElement>(".sheet");
      const max = (host?.clientWidth ?? 320) - calEl.offsetWidth - 12;
      calEl.style.left = `${Math.max(8, Math.min(this._cal.x, max))}px`;
    }
  }

  async _loadHistory(kind: EntryKind): Promise<void> {
    try {
      const res = await this.ctx!.ws<{ entries: Entry[] }>("babylog/entries", { kinds: [kind], limit: 200 });
      const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
      const recent = res.entries.filter((e) => new Date(e.at).getTime() >= cutoff);
      this._amounts = recent.filter((e) => e.amount_ml != null).map((e) => e.amount_ml as number);
      this._durations[kind] = recent
        .filter((e) => e.end)
        .map((e) => (new Date(e.end!).getTime() - new Date(e.at).getTime()) / 60000)
        .filter((m) => m > 0 && m < 240);
    } catch {
      this._amounts = [];
    }
    // Apply the defaults only while the user has not touched the value yet.
    const f = this._form;
    if (f && f.kind === kind) {
      if (!f.amountSet && f.kind === "bottle" && this._amounts.length) f.amount = mode(this._amounts) ?? f.amount;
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

  _changed(): void {
    this.dispatchEvent(new CustomEvent("journal-changed", { bubbles: true, composed: true }));
  }

  /** The EntryForm payload() understands, from the sheet's form. */
  _entryForm(f: Form): EntryForm {
    const running = SESSIONS.includes(f.kind) && f.end == null;
    const end = SESSIONS.includes(f.kind) ? (running ? "" : (f.spanMode === "duration" ? addMinutes(f.start, f.dur) : (f.end ?? ""))) : "";
    return {
      mode: f.mode, id: f.id, kind: f.kind, at: f.start, end, dur: "", text: f.text,
      wet: f.wet, pooped: f.pooped, left: f.left, right: f.right,
      amount: f.kind === "bottle" ? String(f.amount) : "", saving: false, error: null,
    };
  }

  async _save(): Promise<void> {
    const f = this._form;
    if (!f || f.saving) return;
    // A journal add with only photos (already uploaded) and no text: nothing more to write.
    if (f.kind === "comment" && f.mode === "add" && !f.text.trim()) return this._close();
    f.saving = true;
    f.error = null;
    this.requestUpdate();
    try {
      const data = payload(this._entryForm(f));
      if (f.mode === "add") await this.ctx!.ws("babylog/entry/add", { kind: f.kind, ...data });
      else await this.ctx!.ws("babylog/entry/update", { entry_id: f.id, ...data });
      this._changed();
      this._close();
    } catch (err) {
      f.saving = false;
      f.error = errMsg(err);
      this.requestUpdate();
    }
  }

  async _delete(): Promise<void> {
    const f = this._form;
    if (!f?.id) return;
    f.saving = true;
    f.error = null;
    this.requestUpdate();
    try {
      await this.ctx!.ws("babylog/entry/delete", { entry_id: f.id });
      const undo = this._undoDelete(f);
      this._changed();
      this._close();
      this._showToast("Entry deleted", undo);
    } catch (err) {
      f.saving = false;
      f.error = errMsg(err);
      this._confirm = false;
      this.requestUpdate();
    }
  }

  /** Re-add a soft-deleted entry with its fields (its id is gone, as the diaper clear's undo). */
  _undoDelete(f: Form): () => void {
    const form: EntryForm = { ...this._entryForm(f), mode: "add", id: undefined };
    return () => {
      void this.ctx!.ws("babylog/entry/add", { kind: f.kind, ...payload(form) }).then(() => this._changed());
    };
  }

  _showToast(text: string, undo: () => void): void {
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toast = { text, undo };
    this._toastTimer = setTimeout(() => {
      this._toast = null;
      this.requestUpdate();
    }, TOAST_MS);
    this.requestUpdate();
  }
  _undo(): void {
    const t = this._toast;
    this._toast = null;
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this.requestUpdate();
    t?.undo();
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
    const f = this._form;
    return html`
      ${f ? this._sheet(f) : nothing}
      ${this._toast ? this._toastHtml(this._toast) : nothing}
    `;
  }

  _sheet(f: Form): TemplateResult {
    const tint = KINDS[f.kind].color;
    const modal = this.ctx ? !this.ctx.narrow : false;
    const isSession = SESSIONS.includes(f.kind);
    let primary: TemplateResult | typeof nothing = nothing;
    if (f.kind === "bottle") primary = this._amountBlock(f);
    else if (f.kind === "feeding") primary = this._pairBlock(f, "Which side?", [["left", "Left"], ["right", "Right"]]);
    else if (f.kind === "diaper") primary = this._pairBlock(f, "What was in it?", [["wet", "Wet"], ["pooped", "Poopy"]]);
    else if (f.kind === "comment" || f.kind === "photo") primary = this._journalBlock(f);

    const timing = isSession ? this._sessionBlock(f) : this._whenField(f);
    const timingShown = !f.quick || f.endFixed || this._shownMore; // a late start: the duration is the question
    const canNote = f.kind !== "comment" && f.kind !== "photo";
    const noteShown = canNote && this._shownMore;
    const moreBtn = !this._shownMore && (canNote || f.quick)
      ? html`<button class="more-btn" @click=${() => this._set2({ _shownMore: true })}>${icon(mdiPlus)} ${f.quick && !timingShown ? "More options" : "Add a note"}</button>`
      : nothing;

    return html`
      <div class="scrim ${this._shown ? "show" : ""}" @click=${() => (this._cal ? this._closeCal() : this._close())}></div>
      <div class="sheet ${modal ? "modal" : ""} ${this._shown ? "show" : ""}" style="--tint:${tint}" role="dialog" aria-modal="true">
        <div class="grab"></div>
        <div class="shead">
          <span class="hic" style="background:${tint}">${icon(KIND_ICON[f.kind])}</span>
          <h3>${f.title}${f.subtitle ? html`<span class="ssub">${f.subtitle}</span>` : nothing}</h3>
          <button class="x" aria-label="Close" @click=${() => this._close()}>${icon(mdiClose)}</button>
        </div>
        ${primary}
        ${timingShown ? timing : nothing}
        ${moreBtn}
        ${noteShown ? this._noteField(f) : nothing}
        ${f.error ? html`<div class="err">${f.error}</div>` : nothing}
        ${this._confirm ? this._confirmHtml(f) : this._acts(f)}
        ${this._cal ? this._calendar() : nothing}
      </div>`;
  }

  _shownMore = false;
  _set2(patch: Record<string, unknown>): void {
    Object.assign(this, patch);
    this.requestUpdate();
  }

  _amountBlock(f: Form): TemplateResult {
    const picks = !f.amountSet && this._amounts?.length ? topValues(this._amounts, 4) : [];
    return html`
      <div class="field"><div class="flabel">Amount</div>
        <div class="amt">
          <button class="step" aria-label="Less" @click=${() => this._amountTo(f.amount - AMOUNT_STEP)}>−</button>
          ${this._edit === "amount"
            ? html`<span class="num">${this._editInput("amount", "Amount in millilitres", String(f.amount), { type: "number", mode: "numeric", cls: "amountedit" })}<small>mL</small></span>`
            : html`<span class="num" role="spinbutton" tabindex="0" aria-label="Amount in millilitres" aria-valuenow=${f.amount}
                title="Drag to adjust, tap to type"
                @pointerdown=${(e: PointerEvent) => this._amountDown(e)} @pointermove=${(e: PointerEvent) => this._amountMove(e)}
                @pointerup=${() => this._amountUp()} @pointercancel=${() => this._amountUp(false)}
                @keydown=${(e: KeyboardEvent) => this._amountKey(e)}>${f.amount}<small>mL</small></span>`}
          <button class="step" aria-label="More" @click=${() => this._amountTo(f.amount + AMOUNT_STEP)}>+</button>
        </div></div>
      ${picks.length
        ? html`<div class="field"><div class="flabel">Usual amounts</div>
            <div class="picks">${picks.map((v) => html`<button class="pick" @click=${() => this._amountTo(v)}>${v}</button>`)}</div></div>`
        : nothing}`;
  }
  _amountKey(ev: KeyboardEvent): void {
    if (!this._form) return;
    if (ev.key === "Enter" || ev.key === " ") this._editKey(ev, "amount");
    else if (ev.key === "ArrowUp") (ev.preventDefault(), this._amountTo(this._form.amount + AMOUNT_STEP));
    else if (ev.key === "ArrowDown") (ev.preventDefault(), this._amountTo(this._form.amount - AMOUNT_STEP));
  }

  _pairBlock(f: Form, label: string, opts: [keyof Pick<Form, "left" | "right" | "wet" | "pooped">, string][]): TemplateResult {
    const colOf = (key: string) => (key === "pooped" ? C.poopy : key === "wet" ? C.wet : key === "left" ? C.left : C.right);
    return html`<div class="field"><div class="flabel">${label}</div>
      <div class="pair">${opts.map(([key, txt]) => html`<button class="big-toggle ${f[key] ? "on" : ""}" style="--tc:${colOf(key)}"
        aria-pressed=${String(!!f[key])} @click=${() => this._toggle(key)}>${txt}</button>`)}</div></div>`;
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
      second = html`<div class="timefield dur" role="spinbutton" tabindex="0" aria-label="Duration" title="Drag to adjust, tap to type"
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
    const running = which === "end" && f.end == null;
    return html`<button class="timefield datefield ${running ? "muted" : ""}" @click=${(e: Event) => this._openCal(e, which)}
      aria-label=${which === "start" ? "Start date" : "End date"}>${day(datePart(v), this._lang, { weekday: "short", day: "numeric", month: "short" })}</button>`;
  }
  _timeField(f: Form, which: "start" | "end"): TemplateResult {
    const v = (which === "start" ? f.start : f.end) ?? this._nowLocal();
    const running = which === "end" && f.end == null;
    const label = which === "start" ? "Start time" : "End time";
    // A text field, not <input type="time">: the Home Assistant Mac app (Catalyst) crashes opening its
    // iOS wheel picker (UIPickerView is unsupported on Mac). The numeric keypad has no ":", so "1330" works too.
    if (this._edit === which) return this._editInput(which, label, timePart(v), { type: "text", mode: "numeric", cls: "timefield" });
    return html`<div class="timefield ${running ? "muted" : ""}" role="spinbutton" tabindex="0" aria-label=${label}
      title="Drag to adjust, tap to type"
      @pointerdown=${(e: PointerEvent) => this._timeDown(e, which)} @pointermove=${(e: PointerEvent) => this._timeMove(e, which)}
      @pointerup=${() => this._timeUp(which)} @pointercancel=${() => this._timeUp(which, false)}
      @keydown=${(e: KeyboardEvent) => this._editKey(e, which)}>${timePart(v)}</div>`;
  }

  _journalBlock(f: Form): TemplateResult {
    const canPhotos = f.mode === "add" && f.kind === "comment";
    return html`
      <div class="field"><div class="flabel">Journal entry</div>
        <wa-textarea class="note" resize="auto" rows="2" placeholder=${f.kind === "photo" ? "Caption" : "Write about the day…"}
          .value=${f.text} @input=${(e: Event) => this._set({ text: (e.target as HTMLTextAreaElement).value })}></wa-textarea></div>
      ${canPhotos
        ? html`<div class="field"><div class="flabel">Photos</div>
            <div class="photos">
              ${this._photos.map((p, i) => html`<div class="photo-tile ${p.busy ? "busy" : ""}"><img src=${p.src} alt="" />
                <button class="rm" aria-label="Remove" @click=${() => this._removePhoto(i)}>${icon(mdiClose)}</button></div>`)}
              <button class="photo-add" @click=${() => this.shadowRoot?.querySelector<HTMLInputElement>("#files")?.click()}>${icon(mdiImageOutline)}Add</button>
            </div>
            <input type="file" id="files" accept="image/*,video/*,.heic,.heif,.mov,.mp4" multiple hidden @change=${(e: Event) => {
              const input = e.target as HTMLInputElement;
              void this._upload([...(input.files ?? [])]);
              input.value = "";
            }} />
            ${this._uploading ? html`<div class="uploading">${spinner()} Adding ${this._uploading} item${this._uploading === 1 ? "" : "s"}…</div>` : nothing}</div>`
        : nothing}`;
  }

  async _upload(files: File[]): Promise<void> {
    const f = this._form;
    if (!f) return;
    const media = files.filter(
      (x) => x.type.startsWith("image/") || x.type.startsWith("video/") || /\.(heic|heif|mov|mp4)$/i.test(x.name),
    );
    if (!media.length) return;
    this._uploading = media.length;
    this.requestUpdate();
    const errors: string[] = [];
    for (const file of media) {
      const err = await uploadPhoto(this.ctx!, file, { caption: f.text.trim(), defaultAt: f.start });
      if (err) errors.push(err);
      this._uploading -= 1;
      this.requestUpdate();
    }
    this._uploading = 0;
    if (errors.length) f.error = errors.join(" · ");
    else this._changed();
    this.requestUpdate();
  }
  _removePhoto(i: number): void {
    this._photos.splice(i, 1);
    this.requestUpdate();
  }

  _noteField(f: Form): TemplateResult {
    return html`<div class="field"><div class="flabel">Note</div>
      <wa-textarea class="note" resize="auto" rows="1" placeholder="Anything to remember…"
        .value=${f.text} @input=${(e: Event) => this._set({ text: (e.target as HTMLTextAreaElement).value })}></wa-textarea></div>`;
  }

  _acts(f: Form): TemplateResult {
    const saveLabel = f.kind === "bottle" && f.quick ? "Save feed" : f.mode === "edit" ? "Save" : "Add";
    const quickFeed = f.quick && f.kind === "bottle";
    return html`<div class="acts">
      ${f.mode === "edit"
        ? html`<button class="trash" aria-label="Delete" @click=${() => this._set2({ _confirm: true })}>${icon(mdiTrashCanOutline)}</button>`
        : html`<span></span>`}
      <span></span>
      ${quickFeed ? nothing : html`<ha-button class="btn" appearance="outlined" ?disabled=${f.saving} @click=${() => this._close()}>Cancel</ha-button>`}
      <ha-button class="btn primary save" ?loading=${f.saving} @click=${() => void this._save()}>${saveLabel}</ha-button>
    </div>`;
  }

  _confirmHtml(f: Form): TemplateResult {
    return html`<div class="confirm">
      <span class="ctext">Delete this entry? It can be undone.</span>
      <ha-button class="btn" appearance="outlined" @click=${() => this._set2({ _confirm: false })}>Keep</ha-button>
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

  _toastHtml(t: { text: string }): TemplateResult {
    return html`<div class="toast"><span>${t.text}</span><button @click=${() => this._undo()}>Undo</button></div>`;
  }

  static styles = [
    baseStyles,
    css`
      :host {
        display: contents;
      }
      .scrim {
        position: fixed;
        inset: 0;
        z-index: 8;
        background: rgba(0, 0, 0, 0.4);
        opacity: 0;
        transition: opacity 0.18s;
      }
      .scrim.show {
        opacity: 1;
      }
      .sheet {
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: 9;
        margin: 0 auto;
        max-width: 460px;
        box-sizing: border-box;
        background: var(--card-background-color);
        border-top-left-radius: 24px;
        border-top-right-radius: 24px;
        box-shadow: 0 -12px 40px rgba(0, 0, 0, 0.22);
        padding: 12px 20px 24px;
        display: grid;
        gap: 16px;
        max-height: 94vh;
        overflow-y: auto;
        transform: translateY(102%);
        transition: transform 0.22s ease;
      }
      .sheet.show {
        transform: translateY(0);
      }
      .grab {
        width: 40px;
        height: 5px;
        border-radius: 3px;
        background: var(--divider-color);
        margin: 0 auto;
      }
      .shead {
        display: grid;
        grid-template-columns: 40px 1fr auto;
        align-items: center;
        column-gap: 12px;
      }
      .hic {
        width: 40px;
        height: 40px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .hic svg {
        width: 22px;
        height: 22px;
        fill: #fff;
      }
      .shead h3 {
        margin: 0;
        font-size: 18px;
        font-weight: 600;
      }
      .ssub {
        display: block;
        margin-top: 1px;
        font-size: 12px;
        font-weight: 400;
        color: var(--secondary-text-color);
        font-variant-numeric: tabular-nums;
      }
      .x {
        border: 0;
        background: none;
        cursor: pointer;
        color: var(--secondary-text-color);
        padding: 6px;
        border-radius: 8px;
      }
      .x:hover {
        background: var(--secondary-background-color);
      }
      .x svg {
        width: 22px;
        height: 22px;
        fill: currentColor;
        display: block;
      }
      .field {
        display: grid;
        gap: 6px;
      }
      .flabel {
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--secondary-text-color);
        min-height: 16px;
      }
      .amt {
        display: grid;
        grid-template-columns: 44px 1fr 44px;
        align-items: center;
        background: var(--secondary-background-color);
        border-radius: 14px;
        padding: 14px;
      }
      .amt .step {
        border: 0;
        background: var(--card-background-color);
        width: 44px;
        height: 44px;
        border-radius: 50%;
        cursor: pointer;
        font-size: 22px;
        color: var(--secondary-text-color);
        line-height: 1;
        justify-self: center;
      }
      .num {
        font-size: 40px;
        font-weight: 700;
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
        font-size: 15px;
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
        border-radius: 10px;
        padding: 10px 0;
        font: inherit;
        font-size: 15px;
        cursor: pointer;
      }
      .pick:hover {
        border-color: var(--tint);
      }
      .pair {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }
      .big-toggle {
        border: 2px solid var(--divider-color);
        background: var(--card-background-color);
        color: var(--primary-text-color);
        border-radius: 14px;
        padding: 18px 10px;
        font: inherit;
        font-size: 15px;
        font-weight: 600;
        cursor: pointer;
      }
      .big-toggle.on {
        border-color: var(--tc);
        background: color-mix(in srgb, var(--tc) 14%, var(--card-background-color));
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
        font-size: 12px;
        font-weight: 600;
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
        background: var(--tint);
        border-color: var(--tint);
        color: #fff;
      }
      .dur {
        grid-column: 1 / -1;
      }
      .note {
        width: 100%;
      }
      .note::part(textarea) {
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
      }
      .photo-tile img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .photo-tile .rm {
        position: absolute;
        top: 4px;
        right: 4px;
        width: 22px;
        height: 22px;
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
        width: 14px;
        height: 14px;
        fill: #fff;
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
        font-size: 11px;
      }
      .photo-add svg {
        width: 22px;
        height: 22px;
        fill: currentColor;
      }
      .uploading {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        color: var(--secondary-text-color);
      }
      .more-btn {
        width: 100%;
        border: 1px solid var(--divider-color);
        background: var(--card-background-color);
        color: var(--primary-text-color);
        border-radius: 12px;
        padding: 12px;
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
      }
      .more-btn:hover {
        border-color: var(--primary-color);
        color: var(--primary-color);
      }
      .more-btn svg {
        width: 18px;
        height: 18px;
        fill: currentColor;
      }
      .err {
        color: var(--error-color, #db4437);
        font-size: 13px;
      }
      .acts {
        display: grid;
        grid-template-columns: auto 1fr auto auto;
        align-items: center;
        gap: 10px;
      }
      .trash {
        border: 1px solid var(--divider-color);
        background: var(--card-background-color);
        width: 46px;
        height: 46px;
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
      .trash svg {
        width: 22px;
        height: 22px;
        fill: currentColor;
      }
      .btn {
        --ha-button-height: 46px;
      }
      .acts .btn.save,
      .confirm .btn.danger {
        min-width: 110px;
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
        font-size: 14px;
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
        font-size: 11px;
        color: var(--secondary-text-color);
        padding: 4px 0;
        text-transform: uppercase;
      }
      .cald {
        border: 0;
        background: none;
        color: var(--primary-text-color);
        font: inherit;
        font-size: 13px;
        height: 30px;
        border-radius: 8px;
        cursor: pointer;
      }
      .cald:hover {
        background: var(--secondary-background-color);
      }
      .cald.on {
        background: var(--tint);
        color: #fff;
        font-weight: 600;
      }
      .toast {
        position: fixed;
        left: 50%;
        bottom: 20px;
        transform: translateX(-50%);
        z-index: 10;
        display: flex;
        align-items: center;
        gap: 16px;
        background: #323232;
        color: #fff;
        border-radius: 10px;
        padding: 12px 16px;
        font-size: 14px;
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.3);
      }
      .toast button {
        border: 0;
        background: none;
        color: var(--c-wet, #6cc5ad);
        font: inherit;
        font-weight: 700;
        cursor: pointer;
        text-transform: uppercase;
        font-size: 13px;
      }
      .sheet.modal {
        left: 50%;
        top: 50%;
        right: auto;
        bottom: auto;
        width: 440px;
        max-height: 88vh;
        border-radius: 22px;
        padding: 16px 22px 20px;
        transform: translate(-50%, -46%);
        opacity: 0;
        transition: opacity 0.18s, transform 0.18s;
      }
      .sheet.modal.show {
        transform: translate(-50%, -50%);
        opacity: 1;
      }
      .sheet.modal .grab {
        display: none;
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
