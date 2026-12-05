// <junior-journal>: log entries as one element, used by the Journal tab (every entry of every
// kind) and the Day tab (that day's entries). It draws the entries on a timeline (grouped by day
// when they span several), has an add box on top (a note straight away, or a sleep, breast feed,
// bottle or diaper with its own fields, or photos) and edits and deletes entries in place,
// through babylog/entry/*. After a change it fires `journal-changed` so its owner reloads.
//
//   el.ctx = ctx                      // the tab's ctx (ws, lang, hass, open)
//   el.entries = [{id, kind?, at, end?, date, text, wet, pooped, left_breast, right_breast, amount_ml}]
//                                     // kind missing = a note (comment)
//   el.options = {
//     day: "YYYY-MM-DD" | null,       // one day: new entries default to that day
//     add: true,                      // the add box on top
//     groups: true,                   // day headers (several days)
//     link: true,                     // day headers / times open the Day tab
//     fold: ["comment", "photo"],     // only these kinds until "Show all entries"
//     empty: "text when there are no entries", emptyFolded: "... when the folded ones hide all",
//   }
//
// Times are Home Assistant's local time, shown and sent (without a zone).

import "@home-assistant/webawesome/dist/components/input/input.js";
import "@home-assistant/webawesome/dist/components/textarea/textarea.js";
import { mdiClose, mdiDotsHorizontal } from "@mdi/js";
import { css, html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";

import { clock, dateOf, diffDays, minutesOf } from "../kit/dates.js";
import "../kit/ha/button.js";
import { baseStyles, C, day, dayOfMonth, errMsg, HA, hm, iconButton, spinner, timeOf } from "./common.js";
import type { Ctx, Entry, EntryKind } from "./types.js";

export const KINDS: Record<EntryKind, { label: string; color: string; session?: boolean }> = {
  comment: { label: "Note", color: C.note },
  sleep: { label: "Sleep", color: C.sleep, session: true },
  feeding: { label: "Breast", color: C.feed, session: true },
  bottle: { label: "Bottle", color: C.bottle, session: true },
  diaper: { label: "Diaper", color: C.wet },
  photo: { label: "Photo", color: C.photo },
};
const ADD_KINDS: EntryKind[] = ["sleep", "feeding", "bottle", "diaper"];
// Folded lists (the Day tab) show these kinds until "show all" is on; kept while the panel is open.
let SHOW_ALL = false;
// Signed photo URLs by "<id>|<size>" (auth/sign_path), for <img>.
const SIGNED = new Map<string, Promise<string>>();

export interface JournalOptions {
  day?: string | null;
  add?: boolean;
  groups?: boolean;
  link?: boolean;
  fold?: EntryKind[];
  empty?: string;
  emptyFolded?: string;
}

/** The open entry form. Times are datetime-local values ("YYYY-MM-DDTHH:MM", HA's zone). */
export interface EntryForm {
  mode: "add" | "edit";
  id?: string;
  kind: EntryKind;
  at: string;
  end: string;
  dur: string;
  text: string;
  wet: boolean;
  pooped: boolean;
  left: boolean;
  right: boolean;
  amount: string;
  saving: boolean;
  error: string | null;
  /** The add box's note, saved straight away. */
  quick?: boolean;
}

/** Minutes from "1h 20m", "1:20", "80", "1h", "20m"; null when empty or unreadable. */
export function parseDuration(text: string | null | undefined): number | null {
  const t = String(text ?? "").trim().toLowerCase();
  if (!t) return null;
  let m = t.match(/^(\d+):(\d{1,2})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = t.match(/^(?:(\d+(?:[.,]\d+)?)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/);
  if (m && (m[1] || m[2])) return Math.round(Number((m[1] ?? "0").replace(",", ".")) * 60 + Number(m[2] ?? 0));
  m = t.match(/^\d+$/);
  return m ? Number(t) : null;
}

/** Minutes as a duration field shows them: "1h 05m", "45m". */
export const durationText = (min: number | null): string =>
  min == null ? "" : min >= 60 ? `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m` : `${min}m`;

/** Minutes between two datetime-local values (same zone), or null. */
export const minutesBetween = (a: string, b: string): number | null =>
  a && b ? Math.round((new Date(`${b}:00Z`).getTime() - new Date(`${a}:00Z`).getTime()) / 60000) : null;

/** A datetime-local value plus minutes. */
export const addMinutes = (v: string, min: number): string =>
  new Date(new Date(`${v}:00Z`).getTime() + min * 60000).toISOString().slice(0, 16);

/** "YYYY-MM-DDTHH:MM" of an instant in a time zone (a datetime-local value). */
export const local = (iso: string | Date, tz: string | undefined): string => `${dateOf(iso, tz)}T${clock(minutesOf(iso, tz))}`;

/** What a form sends to babylog/entry/add or update (besides kind / entry_id). */
export function payload(f: EntryForm): Record<string, unknown> {
  const k = KINDS[f.kind];
  const data: Record<string, unknown> = { at: f.at };
  if (k.session) data.end = f.end || null;
  if (f.kind === "comment" || f.kind === "photo") data.text = f.text;
  else data.text = f.text.trim() || null;
  if (f.kind === "bottle") data.amount_ml = f.amount === "" ? null : Number(f.amount);
  if (f.kind === "feeding") Object.assign(data, { left_breast: f.left, right_breast: f.right });
  if (f.kind === "diaper") Object.assign(data, { wet: f.wet, pooped: f.pooped });
  return data;
}

/** The value of a Web Awesome field an event came from ("" while empty). */
const valueOf = (ev: Event): string => String((ev.target as HTMLElement & { value: unknown }).value ?? "");

export class JuniorJournal extends LitElement {
  static properties = {
    ctx: { attribute: false },
    options: { attribute: false },
    entries: { attribute: false },
  };

  declare ctx?: Ctx;
  declare options?: JournalOptions;
  declare entries?: Partial<Entry>[];

  _o: Required<Pick<JournalOptions, "add" | "groups" | "link">> & JournalOptions = { add: false, groups: false, link: true };
  _entries: Entry[] | null = null;
  _form: EntryForm | null = null;
  _menu: string | null = null; // entry id with its actions open
  _confirm: string | null = null; // entry id asking "delete?"
  _note = ""; // the add box's note text
  _noteError: string | null = null;
  _uploading = 0;
  _busy: string | null = null;
  _rowError: { id: string; text: string } | null = null;
  _photos = new Map<string, string | null>(); // thumbnails: src, or null when it failed
  _lightbox: { src: string | null } | null = null;
  _focusForm = false;

  constructor() {
    super();
    // Drop images anywhere on the list to add them as photos.
    this.addEventListener("dragover", (ev) => {
      if (!this._o.add || ![...(ev.dataTransfer?.items ?? [])].some((i) => i.kind === "file")) return;
      ev.preventDefault();
      this.toggleAttribute("dropping", true);
    });
    this.addEventListener("dragleave", (ev) => {
      if (!this.contains(ev.relatedTarget as Node | null)) this.removeAttribute("dropping");
    });
    this.addEventListener("drop", (ev) => {
      if (!this._o.add) return;
      ev.preventDefault();
      this.removeAttribute("dropping");
      void this._upload([...(ev.dataTransfer?.files ?? [])]);
    });
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("options")) this._o = { add: false, groups: false, link: true, ...this.options };
    if (changed.has("entries")) {
      this._entries = (this.entries ?? []).map((e) => ({ kind: "comment", ...e }) as Entry);
      if (this._form?.mode === "edit" && !this._entries.some((e) => e.id === this._form!.id)) this._form = null;
    }
  }

  protected updated(): void {
    this._showPhotos();
    if (this._focusForm) {
      this._focusForm = false;
      const field = this.shadowRoot?.querySelector<HTMLElement & { updateComplete?: Promise<unknown> }>(".entry-form [data-focus]");
      void Promise.resolve(field?.updateComplete).then(() => field?.focus());
    }
  }

  // MARK: photos

  async _signed(id: string, size: "thumb" | "full"): Promise<string> {
    const key = `${id}|${size}`;
    if (!SIGNED.has(key)) {
      const path = `/api/babylog/photo/${encodeURIComponent(id)}${size === "thumb" ? "?size=thumb" : ""}`;
      SIGNED.set(key, this.ctx!.hass.callWS<{ path: string }>({ type: "auth/sign_path", path, expires: 24 * 3600 }).then((r) => r.path));
    }
    try {
      return await SIGNED.get(key)!;
    } catch (err) {
      SIGNED.delete(key);
      throw err;
    }
  }

  _showPhotos(): void {
    if (!this.ctx) return;
    for (const e of this._shown()) {
      if (e.kind !== "photo" || this._photos.has(e.id)) continue;
      this._photos.set(e.id, "");
      this._signed(e.id, "thumb").then(
        (src) => this._photos.set(e.id, src),
        () => this._photos.set(e.id, null),
      ).finally(() => this.requestUpdate());
    }
  }

  async _openPhoto(id: string): Promise<void> {
    this._lightbox = { src: null };
    this.requestUpdate();
    try {
      const src = await this._signed(id, "full");
      if (this._lightbox) this._lightbox = { src };
    } catch {
      this._lightbox = null;
    }
    this.requestUpdate();
  }

  async _upload(files: File[]): Promise<void> {
    const images = files.filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
    if (!images.length) {
      this._noteError = files.length ? "Only images can be added as photos." : null;
      this.requestUpdate();
      return;
    }
    this._uploading = images.length;
    this._noteError = null;
    this.requestUpdate();
    const caption = this._note.trim();
    const errors: string[] = [];
    for (const file of images) {
      const q = new URLSearchParams({ baby_id: this.ctx!.babyId ?? "", default_at: this._defaultAt() });
      if (caption) q.set("caption", caption);
      try {
        const res = await this.ctx!.hass.fetchWithAuth!(`/api/babylog/photo?${q}`, {
          method: "POST",
          body: file,
          headers: { "Content-Type": file.type || "application/octet-stream" },
        });
        if (!res.ok) errors.push(`${file.name}: ${((await res.json().catch(() => ({}))) as { message?: string }).message ?? res.statusText}`);
      } catch (err) {
        errors.push(`${file.name}: ${errMsg(err)}`);
      }
      this._uploading -= 1;
      this.requestUpdate();
    }
    if (caption && errors.length < images.length) this._note = "";
    this._noteError = errors.length ? errors.join(" · ") : null;
    this._uploading = 0;
    this.requestUpdate();
    if (errors.length < images.length) this._changed();
  }

  get _tz(): string | undefined {
    return HA.tz ?? (this.ctx?.hass?.config?.time_zone || undefined);
  }
  get _lang(): string {
    return this.ctx?.lang ?? navigator.language;
  }
  _time(iso: string): string {
    return timeOf(iso, this._lang);
  }
  _changed(): void {
    this.dispatchEvent(new CustomEvent("journal-changed", { bubbles: true, composed: true }));
  }
  _err(err: unknown): string {
    if ((err as { code?: string } | null)?.code === "not_found") return "This entry no longer exists (deleted in the app?).";
    return errMsg(err);
  }

  /** Default start of a new entry: now on today (or no day), 12:00 on another day. */
  _defaultAt(): string {
    const now = local(new Date(), this._tz);
    const d = this._o.day;
    return !d || d === now.slice(0, 10) ? now : `${d}T12:00`;
  }

  // MARK: writes

  async _submit(which: "note" | "entry"): Promise<void> {
    if (which === "note") {
      const text = this._note.trim();
      if (!text) return;
      this._form = { ...this._blank("comment", text), quick: true };
    }
    const f = this._form;
    if (!f || f.saving) return;
    if (f.kind === "comment" && !f.text.trim()) {
      f.error = "The note is empty.";
      this.requestUpdate();
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(f.at)) {
      f.error = "Pick a start date and time.";
      this.requestUpdate();
      return;
    }
    f.saving = true;
    f.error = null;
    this.requestUpdate();
    try {
      if (f.mode === "add") await this.ctx!.ws("babylog/entry/add", { kind: f.kind, ...payload(f) });
      else await this.ctx!.ws("babylog/entry/update", { entry_id: f.id, ...payload(f) });
      if (f.quick) this._note = "";
      this._form = null;
      this._changed();
    } catch (err) {
      f.saving = false;
      f.error = this._err(err);
      if (f.quick) {
        this._noteError = f.error;
        this._form = null;
      }
    }
    this.requestUpdate();
  }

  async _delete(id: string): Promise<void> {
    this._busy = id;
    this.requestUpdate();
    try {
      await this.ctx!.ws("babylog/entry/delete", { entry_id: id });
      this._confirm = this._menu = null;
      this._entries = (this._entries ?? []).filter((x) => x.id !== id);
      this._changed();
    } catch (err) {
      this._rowError = { id, text: this._err(err) };
    }
    this._busy = null;
    this.requestUpdate();
  }

  // MARK: actions

  _blank(kind: EntryKind, text: string): EntryForm {
    return {
      mode: "add", kind, at: this._defaultAt(), end: "", dur: "", text, wet: true, pooped: false, left: false, right: false,
      amount: "", saving: false, error: null,
    };
  }

  _new(kind: EntryKind): void {
    this._form = this._blank(kind, this._note);
    this._note = "";
    this._menu = this._confirm = null;
    this._focusForm = true;
    this.requestUpdate();
  }

  _edit(id: string): void {
    const e = this._entries?.find((x) => x.id === id);
    if (!e) return;
    const tz = this._tz;
    this._form = {
      mode: "edit", id, kind: e.kind, at: local(e.at, tz), end: e.end ? local(e.end, tz) : "", text: e.text ?? "",
      dur: e.end ? durationText(Math.round((new Date(e.end).getTime() - new Date(e.at).getTime()) / 60000)) : "",
      wet: !!e.wet, pooped: !!e.pooped, left: !!e.left_breast, right: !!e.right_breast,
      amount: e.amount_ml == null ? "" : String(e.amount_ml), saving: false, error: null,
    };
    this._menu = this._confirm = null;
    this._focusForm = true;
    this.requestUpdate();
  }

  _set(patch: Record<string, unknown>): void {
    Object.assign(this, patch);
    this.requestUpdate();
  }

  /** A field of the entry form typed in. Duration and end stay in step: a duration sets the end,
   * an end (or a moved start) updates the duration / end. */
  _field(field: "at" | "end" | "dur" | "text" | "amount", value: string): void {
    const f = this._form;
    if (!f) return;
    f[field] = value;
    if (field === "dur") {
      const min = parseDuration(f.dur);
      if (min != null && f.at) f.end = addMinutes(f.at, min);
    } else if (field === "end") f.dur = durationText(minutesBetween(f.at, f.end));
    else if (field === "at" && f.end) {
      const min = parseDuration(f.dur);
      if (min != null) f.end = addMinutes(f.at, min);
    }
    this.requestUpdate();
  }

  _now(): void {
    const f = this._form;
    if (!f) return;
    f.end = local(new Date(), this._tz);
    f.dur = durationText(minutesBetween(f.at, f.end));
    this.requestUpdate();
  }

  _onKey(ev: KeyboardEvent, which: "note" | "entry"): void {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      void this._submit(which);
    } else if (ev.key === "Escape" && which === "entry") {
      this._form = null;
      this.requestUpdate();
    }
  }

  _onSubmit(ev: Event, which: "note" | "entry"): void {
    ev.preventDefault();
    void this._submit(which);
  }

  // MARK: render

  _summary(e: Entry): { title: string | null; sub: string } {
    const t = (iso: string) => this._time(iso);
    const span = () => {
      if (!e.end) return `since ${t(e.at)} · running`;
      const min = (new Date(e.end).getTime() - new Date(e.at).getTime()) / 60000;
      return `${t(e.at)} – ${t(e.end)} · ${hm(min)}`;
    };
    switch (e.kind) {
      case "sleep":
        return { title: "Sleep", sub: span() };
      case "feeding": {
        const side = e.left_breast && e.right_breast ? "Both sides" : e.left_breast ? "Left" : e.right_breast ? "Right" : "Breast";
        return { title: `Breast · ${side}`, sub: span() };
      }
      case "bottle":
        return { title: `Bottle${e.amount_ml != null ? ` · ${e.amount_ml} mL` : ""}`, sub: span() };
      case "diaper":
        return { title: `Diaper · ${[e.wet && "wet", e.pooped && "poopy"].filter(Boolean).join(" + ") || "dry"}`, sub: t(e.at) };
      default:
        return { title: null, sub: t(e.at) };
    }
  }

  _dayHead(date: string): TemplateResult {
    const lang = this._lang;
    const todayDate = dateOf(new Date(), this._tz);
    const diff = diffDays(date, todayDate);
    let rel = "";
    if (diff === 0 || diff === 1) {
      try {
        rel = new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-diff, "day");
      } catch {
        rel = diff ? "yesterday" : "today";
      }
      rel = rel.charAt(0).toLocaleUpperCase(lang) + rel.slice(1);
    }
    const weekday = day(date, lang, { weekday: "long" });
    const month = day(date, lang, { month: "short", ...(date.slice(0, 4) !== todayDate.slice(0, 4) ? { year: "numeric" } : {}) });
    const inner = html`<span class="badge"><b>${dayOfMonth(date)}</b><small>${month}</small></span>
      <span class="dname"><b>${rel || weekday}</b>${rel ? html`<small>${weekday}</small>` : nothing}</span>`;
    return this._o.link
      ? html`<button class="dayhead" title="Open this day" @click=${() => this.ctx?.open("day", date)}>${inner}<span class="chev">›</span></button>`
      : html`<div class="dayhead">${inner}</div>`;
  }

  _entryForm(f: EntryForm): TemplateResult {
    const k = KINDS[f.kind];
    const dis = f.saving;
    const toggle = (field: "left" | "right" | "wet" | "pooped", label: string) =>
      html`<button type="button" class="toggle${f[field] ? " on" : ""}" aria-pressed=${String(!!f[field])} ?disabled=${dis}
        @click=${() => {
          f[field] = !f[field];
          this.requestUpdate();
        }}>${label}</button>`;
    const when = (field: "at" | "end", label: string, optional = false) => html`<div class="when">
      <span>${label}${optional
          ? html` <ha-button class="link now" appearance="plain" size="xs" @click=${() => this._now()}>set to now</ha-button>`
          : nothing}</span>
      <wa-input type="datetime-local" size="s" .value=${f[field]} ?disabled=${dis} aria-label=${label}
        @input=${(ev: Event) => this._field(field, valueOf(ev))} @change=${(ev: Event) => this._field(field, valueOf(ev))}></wa-input>
    </div>`;
    const text = (rows: number, placeholder: string, focus: boolean) => html`<wa-textarea class="text-field" resize="auto" rows=${rows}
      placeholder=${placeholder} .value=${f.text} ?disabled=${dis} ?data-focus=${focus}
      @input=${(ev: Event) => this._field("text", valueOf(ev))}></wa-textarea>`;
    let fields: TemplateResult;
    if (f.kind === "comment" || f.kind === "photo") {
      fields = html`${text(2, f.kind === "photo" ? "Caption" : "Write a note…", true)}${when("at", "When")}`;
    } else {
      fields = html`<div class="fields">
          ${when("at", k.session ? "Start" : "When")}
          ${k.session
            ? html`${when("end", "End", true)}
                <div class="when dur"><span>Duration</span>
                  <wa-input size="s" .value=${f.dur} placeholder="1h 20m" ?disabled=${dis} aria-label="Duration"
                    @input=${(ev: Event) => this._field("dur", valueOf(ev))}></wa-input></div>`
            : nothing}
          ${f.kind === "bottle"
            ? html`<div class="amount"><span>Amount</span>
                <wa-input type="number" size="s" min="0" max="2000" step="5" inputmode="numeric" without-spin-buttons
                  .value=${f.amount} data-focus ?disabled=${dis} aria-label="Amount"
                  @input=${(ev: Event) => this._field("amount", valueOf(ev))}><span slot="end" class="ml">mL</span></wa-input></div>`
            : nothing}
          ${f.kind === "feeding" ? html`<div class="toggles">${toggle("left", "Left")}${toggle("right", "Right")}</div>` : nothing}
          ${f.kind === "diaper" ? html`<div class="toggles">${toggle("wet", "Wet")}${toggle("pooped", "Poopy")}</div>` : nothing}
        </div>
        ${text(1, "Note (optional)", false)}`;
    }
    const title = f.mode === "add" ? `New ${k.label.toLowerCase()}` : `Edit ${k.label.toLowerCase()}`;
    return html`<form class="entry-form${f.end ? " has-end" : ""}" style="--c:${k.color}"
      @submit=${(ev: Event) => this._onSubmit(ev, "entry")} @keydown=${(ev: KeyboardEvent) => this._onKey(ev, "entry")}>
      <div class="ftitle"><i></i>${title}${k.session ? html`<small class="running">no end: still running</small>` : nothing}</div>
      ${fields}
      <div class="row"><span class="grow"></span>
        <ha-button class="btn cancel" appearance="outlined" ?disabled=${dis} @click=${() => this._set({ _form: null })}>Cancel</ha-button>
        <ha-button class="btn primary save" ?loading=${f.saving} @click=${() => void this._submit("entry")}>${f.mode === "add" ? "Add" : "Save"}</ha-button>
      </div>
      ${f.error ? html`<div class="err">${f.error}</div>` : nothing}
    </form>`;
  }

  _entry(e: Entry): TemplateResult {
    if (this._form?.mode === "edit" && this._form.id === e.id) return html`<li class="entry editing">${this._entryForm(this._form)}</li>`;
    const k = KINDS[e.kind] ?? KINDS.comment;
    const color = e.kind === "diaper" && e.pooped ? C.poopy : k.color;
    const open = this._menu === e.id || this._confirm === e.id;
    const busy = this._busy === e.id;
    const tools =
      this._confirm === e.id
        ? html`<span class="ask">Delete?</span>
            <ha-button class="btn danger" variant="danger" appearance="outlined" ?loading=${busy} ?disabled=${busy}
              @click=${() => void this._delete(e.id)}>Delete</ha-button>
            <ha-button class="btn keep" appearance="outlined" @click=${() => this._set({ _confirm: null, _menu: null })}>Keep</ha-button>`
        : html`<ha-button class="tool edit" appearance="plain" size="xs" @click=${() => this._edit(e.id)}>Edit</ha-button>
            <ha-button class="tool del" appearance="plain" variant="neutral" size="xs" @click=${() => this._set({ _confirm: e.id })}>Delete</ha-button>`;
    const { title, sub } = this._summary(e);
    const src = this._photos.get(e.id);
    const photo =
      e.kind === "photo"
        ? html`<button class="photo" title="Open the photo" style=${e.photo?.width ? `aspect-ratio:${e.photo.width}/${e.photo.height}` : ""}
            @click=${() => void this._openPhoto(e.id)}>${src
              ? html`<img src=${src} alt=${e.text || "Photo"} loading="lazy" />`
              : html`<img alt=${e.text || "Photo"} class=${src === null ? "broken" : ""} />`}</button>`
        : nothing;
    const when =
      this._o.link && !this._o.day
        ? html`<button class="time" title="Open this day" @click=${() => this.ctx?.open("day", e.date)}>${sub}</button>`
        : html`<span class="time">${sub}</span>`;
    return html`<li class="entry kind-${e.kind}${open ? " open" : ""}" style="--c:${color}">
      <div class="meta">${title ? html`<span class="etitle">${title}</span>` : nothing}${when}
        <span class="tools">${tools}</span>
        ${iconButton({ class: "more", path: mdiDotsHorizontal, label: "Edit or delete", onClick: () => this._set({ _menu: this._menu === e.id ? null : e.id }) })}
      </div>
      ${photo}
      ${e.text ? html`<div class="text${title ? " aside" : ""}">${e.text}</div>` : nothing}
      ${this._rowError?.id === e.id ? html`<div class="err">${this._rowError.text}</div>` : nothing}
    </li>`;
  }

  _addBox(): TemplateResult | typeof nothing {
    if (!this._o.add) return nothing;
    if (this._form?.mode === "add" && !this._form.quick) return html`<div class="adding">${this._entryForm(this._form)}</div>`;
    const todayDate = dateOf(new Date(), this._tz);
    const d = this._o.day;
    const placeholder =
      !d || d === todayDate ? "How was today? Write a note…" : `A note for ${day(d, this._lang, { weekday: "long", day: "numeric", month: "long" })}…`;
    const saving = !!(this._form?.quick && this._form.saving);
    const kinds = ADD_KINDS.filter((k) => k !== "feeding" || this.ctx?.baby?.settings?.breastfeeding !== false);
    return html`<form class="note${this._note.trim() ? " has-text" : ""}"
      @submit=${(ev: Event) => this._onSubmit(ev, "note")} @keydown=${(ev: KeyboardEvent) => this._onKey(ev, "note")}>
      <wa-textarea class="note-text" resize="auto" rows="1" placeholder=${placeholder} .value=${this._note} ?disabled=${saving}
        aria-label="New note" @input=${(ev: Event) => this._set({ _note: valueOf(ev), _noteError: null })}></wa-textarea>
      <div class="row">
        <span class="addlabel">Add</span>
        ${kinds.map((k) => html`<button type="button" class="chip" style="--c:${KINDS[k].color}" data-kind=${k} @click=${() => this._new(k)}><i></i>${KINDS[k].label}</button>`)}
        <button type="button" class="chip" style="--c:${KINDS.photo.color}" title="Add photos (or drop them here)"
          @click=${() => this.shadowRoot?.querySelector<HTMLInputElement>("#files")?.click()}><i></i>Photo</button>
        <input type="file" id="files" accept="image/*,.heic,.heif" multiple hidden @change=${(ev: Event) => {
          const input = ev.target as HTMLInputElement;
          void this._upload([...(input.files ?? [])]);
          input.value = "";
        }} />
        <span class="grow"></span>
        <ha-button class="btn primary send" ?loading=${saving} @click=${() => void this._submit("note")}>Add note</ha-button>
      </div>
      ${this._uploading ? html`<div class="uploading">${spinner()} Adding ${this._uploading} photo${this._uploading === 1 ? "" : "s"}…</div>` : nothing}
      ${this._noteError ? html`<div class="err">${this._noteError}</div>` : nothing}
      <div class="drophint">Drop photos to add them${this._o.day ? "" : " (dated by the photo)"}</div>
    </form>`;
  }

  /** The entries shown (folded to fold's kinds until "show all"). */
  _shown(): Entry[] {
    const o = this._o;
    const all = this._entries ?? [];
    return o.fold && !SHOW_ALL ? all.filter((e) => o.fold!.includes(e.kind)) : all;
  }

  render() {
    if (!this.options || !this._entries) return nothing;
    const o = this._o;
    const entries = this._shown();
    let fold: TemplateResult | typeof nothing = nothing;
    if (o.fold) {
      const hidden = this._entries.filter((e) => !o.fold!.includes(e.kind)).length;
      if (hidden)
        fold = html`<button class="fold" aria-expanded=${String(SHOW_ALL)} @click=${() => {
          SHOW_ALL = !SHOW_ALL;
          this.requestUpdate();
        }}>${SHOW_ALL
          ? "Only notes and photos"
          : html`Show all entries <span class="count">${hidden} more: feeds, sleeps, diapers</span>`}<span class="chev">${SHOW_ALL ? "▴" : "▾"}</span></button>`;
    }
    let list: TemplateResult | typeof nothing = nothing;
    if (!entries.length) {
      list = o.empty ? html`<div class="empty">${this._entries.length ? (o.emptyFolded ?? o.empty) : o.empty}</div>` : nothing;
    } else if (o.groups) {
      const groups: { date: string; items: Entry[] }[] = [];
      for (const e of entries) {
        const g = groups[groups.length - 1];
        if (g && g.date === e.date) g.items.push(e);
        else groups.push({ date: e.date, items: [e] });
      }
      list = html`${groups.map((g) => html`<section>${this._dayHead(g.date)}<ul>${g.items.map((e) => this._entry(e))}</ul></section>`)}`;
    } else list = html`<ul>${entries.map((e) => this._entry(e))}</ul>`;

    return html`${this._addBox()}${list}${fold}
      ${this._lightbox
        ? html`<div class="lightbox" @click=${() => this._set({ _lightbox: null })}>
            ${this._lightbox.src ? html`<img alt="Photo" src=${this._lightbox.src} />` : nothing}
            ${iconButton({ class: "close", path: mdiClose, label: "Close", onClick: () => this._set({ _lightbox: null }) })}
          </div>`
        : nothing}`;
  }

  static styles = [
    baseStyles,
    css`
      :host {
        display: block;
        --note: #e9cf6f;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0 0 0 18px;
        position: relative;
      }
      ul::before {
        content: "";
        position: absolute;
        left: 5px;
        top: 10px;
        bottom: 10px;
        width: 2px;
        border-radius: 1px;
        background: color-mix(in srgb, var(--secondary-text-color) 22%, transparent);
      }
      .entry {
        position: relative;
        padding: 7px 0 9px 10px;
      }
      .entry::before {
        content: "";
        position: absolute;
        left: -17px;
        top: 12px;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: var(--c);
        box-shadow: 0 0 0 3px var(--card-background-color, white);
      }
      .meta {
        display: flex;
        align-items: baseline;
        gap: 4px 10px;
        min-height: 24px;
        flex-wrap: wrap;
      }
      .etitle {
        font-size: 14px;
        font-weight: 500;
      }
      .time {
        font-size: 12px;
        color: var(--secondary-text-color);
        font-variant-numeric: tabular-nums;
        letter-spacing: 0.01em;
        border: 0;
        background: none;
        padding: 0;
        font-family: inherit;
      }
      button.time {
        cursor: pointer;
      }
      button.time:hover {
        color: var(--primary-color);
      }
      .kind-comment .meta {
        align-items: center;
      }
      .text {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font-size: 15px;
        line-height: 1.5;
        margin-top: 1px;
      }
      .text.aside {
        font-size: 13px;
        color: var(--secondary-text-color);
        font-style: italic;
      }
      .tools {
        display: none;
        align-items: center;
        gap: 6px;
        margin-left: auto;
        font-size: 13px;
      }
      .entry.open .tools,
      .entry:hover .tools {
        display: inline-flex;
      }
      .entry.open .more {
        display: none;
      }
      .tool {
        --ha-button-height: 24px;
        --wa-form-control-padding-inline: 6px;
        font-size: 13px;
      }
      .tool.del {
        color: var(--secondary-text-color);
      }
      .tool.del:hover {
        color: var(--error-color, #db4437);
      }
      .more {
        margin-left: auto;
        --icon-button-size: 28px;
        --icon-size: 18px;
        color: var(--secondary-text-color);
        display: none;
        align-self: center;
      }
      @media (hover: none) {
        .more {
          display: inline-flex;
        }
        .entry:hover .tools {
          display: none;
        }
        .entry.open .tools {
          display: inline-flex;
        }
      }
      .ask {
        color: var(--secondary-text-color);
        font-size: 13px;
      }
      .err {
        color: var(--error-color, #db4437);
        font-size: 13px;
        margin-top: 6px;
      }
      .empty {
        color: var(--secondary-text-color);
        font-size: 14px;
        padding: 4px 0 8px;
      }
      section {
        margin-bottom: 14px;
      }
      section ul {
        margin-left: 22px;
      }
      .dayhead {
        display: flex;
        align-items: center;
        gap: 12px;
        border: 0;
        background: none;
        padding: 4px 0 6px;
        color: inherit;
        font: inherit;
        text-align: left;
        width: 100%;
      }
      button.dayhead {
        cursor: pointer;
      }
      button.dayhead:hover .dname b {
        color: var(--primary-color);
      }
      .badge {
        width: 44px;
        height: 44px;
        border-radius: 12px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        flex: none;
        background: color-mix(in srgb, var(--note) 22%, var(--card-background-color, white));
        line-height: 1;
      }
      .badge b {
        font-size: 18px;
        font-weight: 600;
      }
      .badge small {
        font-size: 11px;
        color: var(--secondary-text-color);
        margin-top: 2px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .dname {
        display: flex;
        flex-direction: column;
        line-height: 1.25;
      }
      .dname b {
        font-size: 15px;
        font-weight: 500;
      }
      .dname small {
        font-size: 12px;
        color: var(--secondary-text-color);
      }
      .chev {
        margin-left: auto;
        color: var(--secondary-text-color);
        font-size: 20px;
        opacity: 0.6;
      }
      form {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      form .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 8px;
      }
      .grow {
        flex: 1;
      }
      .text-field {
        width: 100%;
      }
      .text-field::part(textarea) {
        max-height: 320px;
      }
      .note {
        background: var(--secondary-background-color);
        border: 1px solid var(--divider-color);
        border-radius: 14px;
        padding: 10px 12px;
        margin: 4px 0 14px;
      }
      .note-text {
        --wa-form-control-border-color: transparent;
        --wa-form-control-background-color: transparent;
        --wa-focus-ring: none;
        font-size: 15px;
      }
      .note-text::part(textarea) {
        padding: 4px 2px;
        max-height: 320px;
      }
      .note .send {
        display: none;
      }
      .note.has-text .send {
        display: inline-block;
      }
      .addlabel {
        font-size: 12px;
        color: var(--secondary-text-color);
        margin-right: 2px;
      }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 1px solid var(--divider-color);
        background: var(--card-background-color);
        color: var(--primary-text-color);
        font: inherit;
        font-size: 13px;
        border-radius: 16px;
        padding: 3px 10px;
        cursor: pointer;
      }
      .chip:hover {
        border-color: var(--c);
        background: color-mix(in srgb, var(--c) 14%, var(--card-background-color));
      }
      .chip i {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: var(--c);
      }
      .adding {
        margin: 4px 0 14px;
      }
      .entry-form {
        border: 1px solid var(--divider-color);
        border-left: 3px solid var(--c);
        border-radius: 14px;
        padding: 10px 12px;
        background: var(--secondary-background-color);
      }
      .editing {
        padding-left: 0;
      }
      .editing::before {
        display: none;
      }
      .ftitle {
        display: flex;
        align-items: center;
        gap: 8px;
        font-weight: 500;
        font-size: 14px;
      }
      .ftitle i {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: var(--c);
      }
      .ftitle small {
        font-weight: 400;
        color: var(--secondary-text-color);
        font-size: 12px;
      }
      .fields {
        display: flex;
        flex-wrap: wrap;
        gap: 8px 14px;
        align-items: flex-end;
      }
      .when,
      .amount {
        display: flex;
        flex-direction: column;
        gap: 3px;
        font-size: 12px;
        color: var(--secondary-text-color);
        position: relative;
      }
      .when wa-input,
      .amount wa-input,
      .text-field {
        font-size: 14px;
        color: var(--primary-text-color);
        --wa-form-control-height: 32px;
        --wa-form-control-padding-inline: 8px;
        --wa-form-control-border-radius: 8px;
      }
      .when > span {
        display: flex;
        align-items: center;
        min-height: 22px;
      }
      .when .now {
        --ha-font-size-m: 12px;
        margin-left: 2px;
      }
      .has-end .running,
      .has-end .now {
        display: none;
      }
      .amount wa-input {
        width: 110px;
      }
      .ml {
        font-size: 12px;
        color: var(--secondary-text-color);
      }
      .toggles {
        display: inline-flex;
        gap: 6px;
      }
      .toggle {
        border: 1px solid var(--divider-color);
        background: var(--card-background-color);
        color: var(--primary-text-color);
        font: inherit;
        font-size: 13px;
        border-radius: 16px;
        padding: 5px 14px;
        cursor: pointer;
      }
      .toggle.on {
        background: var(--c);
        border-color: var(--c);
        color: #fff;
        font-weight: 500;
      }
      .kind-comment {
        background: color-mix(in srgb, var(--note) 13%, var(--card-background-color, white));
        border-radius: 12px;
        padding: 9px 12px 10px;
        margin: 4px 0 6px 6px;
        border: 1px solid color-mix(in srgb, var(--note) 30%, transparent);
      }
      .kind-comment::before {
        left: -23px;
        top: 16px;
        width: 12px;
        height: 12px;
      }
      .kind-comment .text {
        font-size: 16px;
      }
      .kind-photo::before {
        top: 14px;
      }
      .photo {
        display: block;
        border: 0;
        padding: 0;
        margin: 6px 0 4px;
        background: var(--secondary-background-color);
        border-radius: 12px;
        overflow: hidden;
        cursor: zoom-in;
        width: min(100%, 360px);
        max-height: 360px;
      }
      .photo img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      .photo img:not([src]),
      .photo img.broken {
        visibility: hidden;
      }
      .lightbox {
        position: fixed;
        inset: 0;
        z-index: 10;
        background: rgba(0, 0, 0, 0.85);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: zoom-out;
      }
      .lightbox img {
        max-width: 96vw;
        max-height: 92vh;
        object-fit: contain;
        border-radius: 6px;
      }
      .lightbox .close {
        position: absolute;
        top: 12px;
        right: 16px;
        color: #fff;
        --icon-button-size: 44px;
        --icon-size: 30px;
      }
      .fold {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        border: 1px dashed var(--divider-color);
        background: none;
        border-radius: 12px;
        padding: 8px 12px;
        margin-top: 6px;
        color: var(--primary-color);
        font: inherit;
        font-size: 14px;
        cursor: pointer;
      }
      .fold .count {
        color: var(--secondary-text-color);
        font-size: 13px;
      }
      .fold .chev {
        margin-left: auto;
      }
      .fold:hover {
        background: var(--secondary-background-color);
      }
      .uploading {
        font-size: 13px;
        color: var(--secondary-text-color);
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .drophint {
        display: none;
      }
      :host([dropping]) .note {
        border-style: dashed;
        border-width: 2px;
        border-color: var(--primary-color);
      }
      :host([dropping]) .drophint {
        display: block;
        text-align: center;
        font-size: 14px;
        color: var(--primary-color);
        padding: 6px 0;
      }
      .dur wa-input {
        width: 110px;
      }
      @media (max-width: 480px) {
        .addlabel {
          display: none;
        }
        .fields {
          flex-direction: column;
          align-items: stretch;
        }
        .when wa-input {
          width: 100%;
        }
      }
    `,
  ];
}

if (!customElements.get("junior-journal")) customElements.define("junior-journal", JuniorJournal);

declare global {
  interface HTMLElementTagNameMap {
    "junior-journal": JuniorJournal;
  }
}
