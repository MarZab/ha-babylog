// <junior-journal>: log entries, on the Journal tab and the Day tab. With day headings (groups) notes
// and photos are cards of their own and the rows between them share one. A tap on an entry opens the
// entry sheet; photos dropped on the list are added, then `journal-changed` makes its owner reload.
//
//   el.ctx = ctx                      // the tab's ctx (ws, lang, hass, open)
//   el.entries = [{id, kind?, at, end?, date, text, wet, pooped, left_breast, right_breast, amount_ml}]
//                                     // kind missing = a note (comment)
//   el.options = {
//     day: "YYYY-MM-DD" | null,       // one day: dropped photos default to that day
//     add: true,                      // photos can be dropped here
//     groups: true,                   // day headings (several days)
//     link: true,                     // day headings open the Day tab
//     empty: "text when there are no entries",
//   }
//
// Times are Home Assistant's local time, shown and sent (without a zone).

import { mdiChevronRight, mdiClose } from "@mdi/js";
import { css, html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";

import { clock, dateOf, diffDays, minutesOf } from "../kit/dates.js";
import { upload } from "../kit/upload.js";
import { baseStyles, day, dot, errMsg, HA, hm, ICON, icon, spinner, timeOf, TINT } from "./common.js";
import { openEntry } from "./entry-open.js";
import type { Ctx, Entry, EntryKind } from "./types.js";

export const KINDS: Record<EntryKind, { label: string; session?: boolean }> = {
  comment: { label: "Note" },
  sleep: { label: "Sleep", session: true },
  feeding: { label: "Breast", session: true },
  bottle: { label: "Bottle", session: true },
  diaper: { label: "Diaper" },
  photo: { label: "Photo" },
};
// Signed photo URLs by "<id>|<size>" (auth/sign_path), for <img>.
const SIGNED = new Map<string, Promise<string>>();

export interface JournalOptions {
  day?: string | null;
  add?: boolean;
  groups?: boolean;
  link?: boolean;
  empty?: string;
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

/** Upload one photo (POST /api/babylog/photo); returns an error line or null on success. With an `id` it
 * can be sent again: if the first try did arrive, what was changed since `before` is written to it. */
export async function uploadPhoto(ctx: Ctx, file: File, opts: { caption?: string; defaultAt: string; id?: string; before?: string }): Promise<string | null> {
  const q = new URLSearchParams({ baby_id: ctx.babyId ?? "", default_at: opts.defaultAt });
  if (opts.caption) q.set("caption", opts.caption);
  if (opts.id) q.set("id", opts.id); // sent again, the server keeps the one it has
  try {
    const entry = await upload<Partial<Entry>>(ctx.hass, `/api/babylog/photo?${q}`, file);
    if (opts.id && entry?.id) {
      const changes: Record<string, unknown> = {};
      if ((entry.text ?? "") !== (opts.caption ?? "")) changes.text = opts.caption ?? "";
      // not when it has the time of the picture itself
      if (opts.before && opts.before !== opts.defaultAt && local(entry.at!, HA.tz) === opts.before) changes.at = opts.defaultAt;
      if (Object.keys(changes).length) await ctx.ws("babylog/entry/update", { entry_id: entry.id, ...changes });
    }
    return null;
  } catch (err) {
    return `${file.name}: ${errMsg(err)}`;
  }
}

/** The images and videos among some files. */
export const mediaFiles = (files: File[]): File[] =>
  files.filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/") || /\.(heic|heif|mov|mp4)$/i.test(f.name));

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
  _error: string | null = null; // why dropped files were not added
  _uploading = 0;
  _photos = new Map<string, string | null>(); // thumbnails: src, or null when it failed
  _lightbox: { src: string | null; video?: boolean } | null = null;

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
    }
  }

  protected updated(): void {
    this._showPhotos();
  }

  // MARK: photos

  async _signed(id: string, size: "thumb" | "full" | "video"): Promise<string> {
    const key = `${id}|${size}`;
    if (!SIGNED.has(key)) {
      const query = size === "full" ? "" : `?size=${size}`;
      const path = `/api/babylog/photo/${encodeURIComponent(id)}${query}`;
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
    for (const e of this._entries ?? []) {
      if (e.kind !== "photo" || this._photos.has(e.id)) continue;
      this._photos.set(e.id, "");
      this._signed(e.id, "thumb").then(
        (src) => this._photos.set(e.id, src),
        () => this._photos.set(e.id, null),
      ).finally(() => this.requestUpdate());
    }
  }

  async _openPhoto(id: string, video = false): Promise<void> {
    this._lightbox = { src: null, video };
    this.requestUpdate();
    try {
      // A video entry plays its transcoded clip (?size=video); a photo shows the full image.
      const src = await this._signed(id, video ? "video" : "full");
      if (this._lightbox) this._lightbox = { src, video };
    } catch {
      this._lightbox = null;
    }
    this.requestUpdate();
  }

  async _upload(files: File[]): Promise<void> {
    const media = mediaFiles(files);
    this._error = files.length && !media.length ? "Only images and videos can be added." : null;
    this._uploading += media.length; // some dropped before may still be going
    this.requestUpdate();
    const ctx = this.ctx!; // the baby and day they were dropped on, also when another is shown since
    const defaultAt = this._defaultAt();
    const errors: string[] = [];
    for (const file of media) {
      const err = await uploadPhoto(ctx, file, { defaultAt });
      if (err) errors.push(err);
      this._uploading -= 1;
      this.requestUpdate();
    }
    if (errors.length) this._error = errors.join(" · ");
    this.requestUpdate();
    if (errors.length < media.length) this._changed();
  }

  get _tz(): string | undefined {
    return HA.tz ?? (this.ctx?.hass?.config?.time_zone || undefined);
  }
  get _lang(): string {
    return this.ctx?.lang ?? navigator.language;
  }
  _changed(): void {
    this.dispatchEvent(new CustomEvent("journal-changed", { bubbles: true, composed: true }));
  }
  /** Default start of a new entry: now on today (or no day), 12:00 on another day. */
  _defaultAt(): string {
    const now = local(new Date(), this._tz);
    const d = this._o.day;
    return !d || d === now.slice(0, 10) ? now : `${d}T12:00`;
  }

  // MARK: render

  /** What an entry says: its line, what else there is to know, and when. */
  _summary(e: Entry): { title: string; sub: string[] } {
    const t = (iso: string) => timeOf(iso, this._lang);
    const min = e.end ? (new Date(e.end).getTime() - new Date(e.at).getTime()) / 60000 : null;
    const took = min == null ? "running" : `took ${hm(min)}`;
    const note = e.text ? [e.text] : [];
    switch (e.kind) {
      case "sleep":
        return min == null ? { title: "Asleep", sub: ["running", ...note] } : { title: `Slept ${hm(min)}`, sub: [`until ${t(e.end!)}`, ...note] };
      case "feeding": {
        const side = e.left_breast && e.right_breast ? "Both breasts" : e.left_breast ? "Left breast" : e.right_breast ? "Right breast" : "Breast";
        return { title: side, sub: [took, ...note] };
      }
      case "bottle":
        return { title: `Bottle${e.amount_ml != null ? `, ${e.amount_ml} mL` : ""}`, sub: [took, ...note] };
      case "diaper":
        return { title: `${e.wet && e.pooped ? "Wet and poopy" : e.pooped ? "Poopy" : e.wet ? "Wet" : "Dry"} diaper`, sub: note };
      case "photo":
        return { title: e.text || (e.photo?.video ? "Video" : "Photo"), sub: [] };
      default:
        return { title: e.text ?? "", sub: [] };
    }
  }

  /** "Today", "Yesterday" or the weekday; and the date that goes with it. */
  _dayName(date: string): { name: string; date: string } {
    const lang = this._lang;
    const now = dateOf(new Date(), this._tz);
    const diff = diffDays(date, now);
    const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", ...(date.slice(0, 4) !== now.slice(0, 4) ? { year: "numeric" } : {}) };
    const weekday = day(date, lang, { weekday: "long" });
    const rel = diff === 0 ? "Today" : diff === 1 ? "Yesterday" : "";
    return { name: rel || weekday, date: `${rel ? `${weekday}, ` : ""}${day(date, lang, opts)}` };
  }

  _dayHead(d: string): TemplateResult {
    const { name, date } = this._dayName(d);
    const inner = html`<b>${name}</b><small>${date}</small>`;
    return this._o.link
      ? html`<button class="dayhead" title="Open this day" @click=${() => this.ctx?.open("day", d)}>${inner}${icon(mdiChevronRight)}</button>`
      : html`<div class="dayhead">${inner}</div>`;
  }

  _entry(e: Entry): TemplateResult {
    const { title, sub } = this._summary(e);
    // One day's list can hold entries of the day before (just after midnight): say so.
    if (this._o.day && e.date !== this._o.day) sub.unshift(this._dayName(e.date).name.toLowerCase());
    const tint = e.kind === "diaper" && e.pooped && !e.wet ? "poopy" : TINT[e.kind];
    const src = this._photos.get(e.id);
    const isVideo = !!e.photo?.video;
    const photo =
      e.kind === "photo"
        ? html`<button class="photo${isVideo ? " video" : ""}" title=${isVideo ? "Play the video" : "Open the photo"} style=${e.photo?.width ? `aspect-ratio:${e.photo.width}/${e.photo.height}` : ""}
            @click=${() => void this._openPhoto(e.id, isVideo)}>${src
              ? html`<img src=${src} alt=${e.text || "Photo"} loading="lazy" />`
              : html`<img alt=${e.text || "Photo"} class=${src === null ? "broken" : ""} />`}${isVideo
              ? html`<span class="live"><span class="rec"></span>LIVE</span>`
              : nothing}</button>`
        : nothing;
    return html`<li class="entry kind-${e.kind}">${photo}
      <button class="line" title="Edit or delete" @click=${() => openEntry(this, { kind: e.kind, mode: "edit", entry: e })}>
        ${dot(tint, e.kind === "diaper" ? ICON[tint === "poopy" ? "poopy" : "wet"] : ICON[e.kind])}
        <span class="what"><span class="etitle">${title}</span>${sub.length ? html`<small>${sub.join(", ")}</small>` : nothing}</span>
        <time>${timeOf(e.at, this._lang)}</time>
      </button></li>`;
  }

  /** A day's entries as cards: a note or photo each its own, the others between them together. */
  _cards(entries: Entry[]): TemplateResult[] {
    const cards: Entry[][] = [];
    const own = (e: Entry) => e.kind === "comment" || e.kind === "photo";
    for (const e of entries) {
      const prev = cards[cards.length - 1];
      if (prev && !own(e) && !own(prev[0])) prev.push(e);
      else cards.push([e]);
    }
    return cards.map((c) => html`<ul class="card">${c.map((e) => this._entry(e))}</ul>`);
  }

  render() {
    if (!this.options || !this._entries) return nothing;
    const o = this._o;
    const entries = this._entries;
    let list: TemplateResult | typeof nothing = nothing;
    if (!entries.length) {
      list = o.empty ? html`<div class="empty">${o.empty}</div>` : nothing;
    } else if (o.groups) {
      const groups: { date: string; items: Entry[] }[] = [];
      for (const e of entries) {
        const g = groups[groups.length - 1];
        if (g && g.date === e.date) g.items.push(e);
        else groups.push({ date: e.date, items: [e] });
      }
      list = html`${groups.map((g) => html`<section>${this._dayHead(g.date)}${this._cards(g.items)}</section>`)}`;
    } else list = html`<ul>${entries.map((e) => this._entry(e))}</ul>`;

    return html`<div class="drophint">Drop photos or videos to add them${o.day ? "" : " (dated by the file)"}</div>
      ${this._uploading ? html`<div class="uploading">${spinner()} Adding ${this._uploading} item${this._uploading === 1 ? "" : "s"}…</div>` : nothing}
      ${this._error ? html`<div class="err" role="alert">${this._error}</div>` : nothing}
      ${list}
      ${this._lightbox
        ? html`<div class="lightbox" @click=${() => this._set({ _lightbox: null })}>
            ${this._lightbox.src
              ? this._lightbox.video
                ? html`<video src=${this._lightbox.src} autoplay loop muted playsinline controls
                    @click=${(ev: Event) => ev.stopPropagation()}></video>`
                : html`<img alt="Photo" src=${this._lightbox.src} />`
              : nothing}
            <ha-icon-button class="iconbtn close" .path=${mdiClose} label="Close" @click=${() => this._set({ _lightbox: null })}></ha-icon-button>
          </div>`
        : nothing}`;
  }

  _set(patch: Record<string, unknown>): void {
    Object.assign(this, patch);
    this.requestUpdate();
  }

  static styles = [
    baseStyles,
    css`
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      ul.card {
        padding: 4px 12px;
        margin-bottom: 8px;
        overflow: hidden;
      }
      .line {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 52px;
        box-sizing: border-box;
        padding: 6px 0;
        border: 0;
        background: none;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      @media (hover: hover) {
        .line:hover .etitle {
          color: var(--primary-color);
        }
      }
      .what {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .etitle {
        display: block;
        font-size: calc(var(--f2) + 1px);
        line-height: 1.35;
        white-space: pre-wrap;
      }
      .what small {
        display: block;
        font-size: calc(var(--f1) + 0.5px);
        line-height: 1.35;
        color: var(--secondary-text-color);
        white-space: pre-wrap;
      }
      time {
        flex: none;
        font-size: var(--f1);
        color: var(--secondary-text-color);
        font-variant-numeric: tabular-nums;
      }
      .err {
        color: var(--error-color, #db4437);
        font-size: var(--f2);
        margin: 6px 0;
      }
      .empty {
        padding: 8px 0;
      }
      section {
        margin-bottom: 18px;
      }
      .dayhead {
        display: flex;
        align-items: baseline;
        gap: 10px;
        width: 100%;
        box-sizing: border-box;
        border: 0;
        background: none;
        padding: 4px 4px 8px 12px;
        color: inherit;
        font: inherit;
        text-align: left;
      }
      button.dayhead {
        cursor: pointer;
      }
      .dayhead b {
        font-size: var(--f3);
        font-weight: 500;
      }
      .dayhead small {
        font-size: var(--f1);
        color: var(--secondary-text-color);
        flex: 1;
      }
      .dayhead .icon {
        align-self: center;
        width: 20px;
        height: 20px;
        color: var(--secondary-text-color);
      }
      .photo {
        display: block;
        position: relative;
        border: 0;
        padding: 0;
        margin: 6px 0;
        background: var(--secondary-background-color);
        border-radius: 12px;
        overflow: hidden;
        cursor: zoom-in;
        width: 100%;
        max-height: 420px;
      }
      /* In a card of its own the photo goes from edge to edge. */
      ul.card .photo {
        width: calc(100% + 24px);
        margin: -4px -12px 4px;
        border-radius: 0;
      }
      .photo.video .live {
        position: absolute;
        top: 8px;
        left: 8px;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 8px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 700;
        color: #fff;
        background: rgba(0, 0, 0, 0.55);
        pointer-events: none;
      }
      .photo.video .rec {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #ff4b4b;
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
      .lightbox img,
      .lightbox video {
        max-width: 96vw;
        max-height: 92vh;
        object-fit: contain;
        border-radius: 6px;
      }
      .lightbox video {
        cursor: default;
      }
      .lightbox .close {
        position: absolute;
        top: 12px;
        right: 16px;
        color: #fff;
        --icon-button-size: 44px;
        --icon-size: 30px;
      }
      .uploading {
        font-size: var(--f2);
        color: var(--secondary-text-color);
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 0;
      }
      .drophint {
        display: none;
      }
      :host([dropping]) .drophint {
        display: block;
        text-align: center;
        font-size: var(--f2);
        color: var(--primary-color);
        border: 2px dashed var(--primary-color);
        border-radius: 12px;
        padding: 16px;
        margin-bottom: 8px;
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
