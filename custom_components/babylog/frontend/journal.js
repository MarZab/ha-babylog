// <junior-journal>: log entries as one component, used by the Journal tab
// (every entry of every kind) and the Day tab (that day's notes). It draws the
// entries on a timeline (grouped by day when they span several), has an add
// box on top (a note straight away, or a sleep, breast feed, bottle or diaper
// with its own fields) and edits and deletes entries in place, through
// babylog/entry/*. After a change it fires `journal-changed` so its owner
// reloads.
//
//   el.ctx = ctx                      // the tab's ctx (ws, lang, hass, open)
//   el.entries = [{id, kind?, at, end?, date, text, wet, pooped, left_breast, right_breast, amount_ml}]
//                                     // kind missing = a note (comment)
//   el.options = {
//     day: "YYYY-MM-DD" | null,       // one day: new entries default to that day
//     add: true,                      // the add box on top
//     groups: true,                   // day headers (several days)
//     link: true,                     // day headers / times open the Day tab
//     empty: "text when there are no entries",
//   }
//
// Times are Home Assistant's local time, shown and sent (without a zone).

import { BASE_STYLE, C, HA, esc, hm, parseDate, timeOf, today } from "./common.js";

export const KINDS = {
  comment: { label: "Note", color: C.note },
  sleep: { label: "Sleep", color: C.sleep, session: true },
  feeding: { label: "Breast", color: C.feed, session: true },
  bottle: { label: "Bottle", color: C.bottle, session: true },
  diaper: { label: "Diaper", color: C.wet },
  photo: { label: "Photo", color: "#6fa8dc" },
};
const ADD_KINDS = ["sleep", "feeding", "bottle", "diaper"];
// Folded lists (the Day tab) show these kinds until "show all" is on; kept while the panel is open.
let SHOW_ALL = false;
// Signed photo URLs by "<id>|<size>" (auth/sign_path), for <img>.
const SIGNED = new Map();

/** Minutes from "1h 20m", "1:20", "80", "1h", "20m"; null when empty or unreadable. */
export function parseDuration(text) {
  const t = String(text ?? "").trim().toLowerCase();
  if (!t) return null;
  let m = t.match(/^(\d+):(\d{1,2})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = t.match(/^(?:(\d+(?:[.,]\d+)?)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/);
  if (m && (m[1] || m[2])) return Math.round(Number((m[1] ?? "0").replace(",", ".")) * 60 + Number(m[2] ?? 0));
  m = t.match(/^\d+$/);
  return m ? Number(t) : null;
}
const durationText = (min) => (min == null ? "" : min >= 60 ? `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m` : `${min}m`);
/** Minutes between two datetime-local values (same zone), or null. */
const minutesBetween = (a, b) => (a && b ? Math.round((new Date(`${b}:00Z`) - new Date(`${a}:00Z`)) / 60000) : null);
/** A datetime-local value plus minutes. */
const addMinutes = (v, min) => new Date(new Date(`${v}:00Z`).getTime() + min * 60000).toISOString().slice(0, 16);

/** Parts of an ISO time in Home Assistant's zone. */
function parts(iso, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz || undefined, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
/** "YYYY-MM-DDTHH:MM" in Home Assistant's zone (a datetime-local value). */
const local = (iso, tz) => {
  const p = parts(iso, tz);
  return `${p.date}T${p.time}`;
};

/** "YYYY-MM-DD" today in Home Assistant's zone. */
export const haToday = (tz) => parts(new Date().toISOString(), tz).date;

class JuniorJournal extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._form = null; // open form: {mode: "add"|"edit", id?, kind, at, end, text, wet, pooped, left, right, amount, saving, error}
    this._menu = null; // entry id with its actions open
    this._confirm = null; // entry id asking "delete?"
    this._note = ""; // the add box's note text
    this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
    this.shadowRoot.addEventListener("input", (ev) => this._onInput(ev));
    this.shadowRoot.addEventListener("change", (ev) => this._onInput(ev));
    this.shadowRoot.addEventListener("keydown", (ev) => this._onKey(ev));
    this.shadowRoot.addEventListener("submit", (ev) => {
      ev.preventDefault();
      this._submit(ev.target.dataset.form);
    });
    // Drop images anywhere on the list to add them as photos.
    this.addEventListener("dragover", (ev) => {
      if (!this._o?.add || ![...(ev.dataTransfer?.items ?? [])].some((i) => i.kind === "file")) return;
      ev.preventDefault();
      this.toggleAttribute("dropping", true);
    });
    this.addEventListener("dragleave", (ev) => {
      if (!this.contains(ev.relatedTarget)) this.removeAttribute("dropping");
    });
    this.addEventListener("drop", (ev) => {
      if (!this._o?.add) return;
      ev.preventDefault();
      this.removeAttribute("dropping");
      this._upload([...(ev.dataTransfer?.files ?? [])]);
    });
    this.shadowRoot.addEventListener("change", (ev) => {
      if (ev.target.id === "files") {
        this._upload([...ev.target.files]);
        ev.target.value = "";
      }
    });
  }

  // MARK: photos

  async _signed(id, size) {
    const key = `${id}|${size}`;
    if (!SIGNED.has(key)) {
      const path = `/api/babylog/photo/${encodeURIComponent(id)}${size === "thumb" ? "?size=thumb" : ""}`;
      SIGNED.set(key, this._ctx.hass.callWS({ type: "auth/sign_path", path, expires: 24 * 3600 }).then((r) => r.path));
    }
    try {
      return await SIGNED.get(key);
    } catch (err) {
      SIGNED.delete(key);
      throw err;
    }
  }

  _showPhotos() {
    for (const img of this.shadowRoot.querySelectorAll("img[data-photo]:not([src])")) {
      this._signed(img.dataset.photo, "thumb").then((src) => (img.src = src)).catch(() => img.classList.add("broken"));
    }
  }

  async _open(id) {
    const box = this.shadowRoot.getElementById("lightbox");
    if (!box) return;
    box.hidden = false;
    box.querySelector("img").removeAttribute("src");
    try {
      box.querySelector("img").src = await this._signed(id, "full");
    } catch {
      box.hidden = true;
    }
  }

  async _upload(files) {
    const images = files.filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
    if (!images.length) {
      this._noteError = files.length ? "Only images can be added as photos." : null;
      return this._render();
    }
    this._uploading = images.length;
    this._noteError = null;
    this._render();
    const caption = this._note.trim();
    const errors = [];
    for (const file of images) {
      const q = new URLSearchParams({ baby_id: this._ctx.babyId, default_at: this._defaultAt() });
      if (caption) q.set("caption", caption);
      try {
        const res = await this._ctx.hass.fetchWithAuth(`/api/babylog/photo?${q}`, {
          method: "POST",
          body: file,
          headers: { "Content-Type": file.type || "application/octet-stream" },
        });
        if (!res.ok) errors.push(`${file.name}: ${(await res.json().catch(() => ({}))).message ?? res.statusText}`);
      } catch (err) {
        errors.push(`${file.name}: ${err.message ?? err}`);
      }
      this._uploading -= 1;
      this._render();
    }
    if (caption && errors.length < images.length) this._note = "";
    this._noteError = errors.length ? errors.join(" · ") : null;
    this._uploading = 0;
    this._render();
    if (errors.length < images.length) this._changed();
  }

  set ctx(ctx) {
    this._ctx = ctx;
  }
  set options(o) {
    this._o = { add: false, groups: false, link: true, ...o };
    this._render();
  }
  set entries(entries) {
    this._entries = (entries ?? []).map((e) => ({ kind: "comment", ...e }));
    if (this._form?.mode === "edit" && !this._entries.some((e) => e.id === this._form.id)) this._form = null;
    this._render();
  }

  get _tz() {
    return HA.tz ?? this._ctx?.hass?.config?.time_zone;
  }
  get _lang() {
    return this._ctx?.lang ?? navigator.language;
  }
  _time(iso) {
    return timeOf(iso, this._lang);
  }
  _changed() {
    this.dispatchEvent(new CustomEvent("journal-changed", { bubbles: true, composed: true }));
  }
  _err(err) {
    if (err?.code === "not_found") return "This entry no longer exists (deleted in the app?).";
    return err?.message ?? String(err);
  }

  /** Default start of a new entry: now on today (or no day), 12:00 on another day. */
  _defaultAt() {
    const tz = this._tz;
    const now = local(new Date().toISOString(), tz);
    const day = this._o.day;
    return !day || day === now.slice(0, 10) ? now : `${day}T12:00`;
  }

  // MARK: writes

  _payload(f) {
    const k = KINDS[f.kind];
    const data = { at: f.at };
    if (k.session) data.end = f.end || null;
    if (f.kind === "comment" || f.kind === "photo") data.text = f.text;
    else data.text = f.text.trim() || null;
    if (f.kind === "bottle") data.amount_ml = f.amount === "" ? null : Number(f.amount);
    if (f.kind === "feeding") Object.assign(data, { left_breast: f.left, right_breast: f.right });
    if (f.kind === "diaper") Object.assign(data, { wet: f.wet, pooped: f.pooped });
    return data;
  }

  async _submit(which) {
    if (which === "note") {
      const text = this._note.trim();
      if (!text) return;
      this._form = { mode: "add", kind: "comment", at: this._defaultAt(), end: "", text, saving: false, error: null, quick: true };
    }
    const f = this._form;
    if (!f || f.saving) return;
    if (f.kind === "comment" && !f.text.trim()) {
      f.error = "The note is empty.";
      return this._render();
    }
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(f.at)) {
      f.error = "Pick a start date and time.";
      return this._render();
    }
    f.saving = true;
    f.error = null;
    this._render();
    try {
      if (f.mode === "add") await this._ctx.ws("babylog/entry/add", { kind: f.kind, ...this._payload(f) });
      else await this._ctx.ws("babylog/entry/update", { entry_id: f.id, ...this._payload(f) });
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
    this._render();
  }

  async _delete(id) {
    this._busy = id;
    this._render();
    try {
      await this._ctx.ws("babylog/entry/delete", { entry_id: id });
      this._confirm = this._menu = null;
      this._entries = this._entries.filter((x) => x.id !== id);
      this._changed();
    } catch (err) {
      this._rowError = { id, text: this._err(err) };
    }
    this._busy = null;
    this._render();
  }

  // MARK: events

  _onClick(ev) {
    const el = ev.target.closest("[data-act]");
    if (!el || el.disabled) return;
    const { act, id, day, kind } = el.dataset;
    if (act === "day") return this._ctx.open("day", day);
    if (act === "photo") return this._open(id);
    if (act === "close") {
      this.shadowRoot.getElementById("lightbox").hidden = true;
      return;
    }
    if (act === "pick") return this.shadowRoot.getElementById("files")?.click();
    if (act === "fold") SHOW_ALL = !SHOW_ALL;
    if (act === "menu") this._menu = this._menu === id ? null : id;
    else if (act === "new") {
      this._form = {
        mode: "add", kind, at: this._defaultAt(), end: "", dur: "", text: this._note, wet: true, pooped: false, left: false, right: false,
        amount: "", saving: false, error: null,
      };
      this._note = "";
      this._menu = this._confirm = null;
    } else if (act === "edit") {
      const e = this._entries.find((x) => x.id === id);
      this._form = {
        mode: "edit", id, kind: e.kind, at: local(e.at, this._tz), end: e.end ? local(e.end, this._tz) : "", text: e.text ?? "",
        dur: e.end ? durationText(Math.round((new Date(e.end) - new Date(e.at)) / 60000)) : "",
        wet: !!e.wet, pooped: !!e.pooped, left: !!e.left_breast, right: !!e.right_breast, amount: e.amount_ml ?? "", saving: false, error: null,
      };
      this._menu = this._confirm = null;
    } else if (act === "cancel") this._form = null;
    else if (act === "ask") this._confirm = id;
    else if (act === "keep") this._confirm = this._menu = null;
    else if (act === "delete") return this._delete(id);
    else if (act === "toggle" && this._form) this._form[el.dataset.field] = !this._form[el.dataset.field];
    else if (act === "now" && this._form) {
      const f = this._form;
      f.end = local(new Date().toISOString(), this._tz);
      f.dur = durationText(minutesBetween(f.at, f.end));
      const form = el.closest("form");
      form.querySelector('[data-field="end"]').value = f.end;
      form.querySelector('[data-field="dur"]').value = f.dur;
      form.classList.add("has-end");
      return;
    }
    this._render();
    if (act === "new" || act === "edit") this.shadowRoot.querySelector("form.entry-form [data-focus]")?.focus();
  }

  _onInput(ev) {
    const { field, form } = ev.target.dataset;
    if (!field) return;
    if (form === "note") {
      this._note = ev.target.value;
      this._noteError = null;
      autosize(ev.target);
      this.shadowRoot.querySelector("form.note")?.classList.toggle("has-text", !!this._note.trim());
    } else if (this._form) {
      const f = this._form;
      f[field] = ev.target.value;
      if (ev.target.tagName === "TEXTAREA") autosize(ev.target);
      // Duration and end stay in step: a duration sets the end, an end (or a
      // moved start) updates the duration / end without re-rendering the field being typed in.
      const set = (name, value) => {
        f[name] = value;
        const input = this.shadowRoot.querySelector(`form[data-form="entry"] [data-field="${name}"]`);
        if (input && input !== ev.target) input.value = value;
      };
      if (field === "dur") {
        const min = parseDuration(f.dur);
        if (min != null && f.at) set("end", addMinutes(f.at, min));
      } else if (field === "end") set("dur", durationText(minutesBetween(f.at, f.end)));
      else if (field === "at" && f.end) {
        const min = parseDuration(f.dur);
        if (min != null) set("end", addMinutes(f.at, min));
      }
      // "Still running" and the "set to now" link follow the end, without re-rendering the form.
      this.shadowRoot.querySelector('form[data-form="entry"]')?.classList.toggle("has-end", !!f.end);
    }
  }

  _onKey(ev) {
    const form = ev.target.closest("form");
    if (!form) return;
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      form.requestSubmit();
    } else if (ev.key === "Escape" && form.dataset.form === "entry") {
      this._form = null;
      this._render();
    }
  }

  // MARK: render

  _summary(e) {
    const t = (iso) => this._time(iso);
    const span = () => {
      if (!e.end) return `since ${t(e.at)} · running`;
      const min = (new Date(e.end) - new Date(e.at)) / 60000;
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
      case "photo":
        return { title: null, sub: t(e.at) };
      default:
        return { title: null, sub: t(e.at) };
    }
  }

  _dayHead(date) {
    const lang = this._lang;
    const d = parseDate(date);
    const todayDate = haToday(this._tz);
    const diff = Math.round((parseDate(todayDate) - d) / 86400000);
    let rel = "";
    if (diff === 0 || diff === 1) {
      try {
        rel = new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-diff, "day");
      } catch {
        rel = diff ? "yesterday" : "today";
      }
      rel = rel.charAt(0).toLocaleUpperCase(lang) + rel.slice(1);
    }
    const weekday = d.toLocaleDateString(lang, { weekday: "long" });
    const month = d.toLocaleDateString(lang, { month: "short", ...(d.getFullYear() !== parseDate(todayDate).getFullYear() ? { year: "numeric" } : {}) });
    const inner = `<span class="badge"><b>${d.getDate()}</b><small>${esc(month)}</small></span>
      <span class="dname"><b>${esc(rel || weekday)}</b>${rel ? `<small>${esc(weekday)}</small>` : ""}</span>`;
    return this._o.link
      ? `<button class="dayhead" data-act="day" data-day="${esc(date)}" title="Open this day">${inner}<span class="chev">›</span></button>`
      : `<div class="dayhead">${inner}</div>`;
  }

  _entryForm(f) {
    const k = KINDS[f.kind];
    const dis = f.saving ? "disabled" : "";
    const toggle = (field, label) =>
      `<button type="button" class="toggle${f[field] ? " on" : ""}" data-act="toggle" data-field="${field}" aria-pressed="${!!f[field]}" ${dis}>${label}</button>`;
    const when = (field, label, optional) => `<div class="when"><span>${label}${
        optional ? ` <button type="button" class="link now" data-act="now" data-field="${field}">set to now</button>` : ""
      }</span>
        <input type="datetime-local" data-field="${field}" value="${esc(f[field])}" ${dis} ${optional ? "" : "required"} aria-label="${label}"></div>`;
    let fields = "";
    if (f.kind === "comment" || f.kind === "photo") {
      fields = `<textarea data-field="text" rows="2" data-focus placeholder="${f.kind === "photo" ? "Caption" : "Write a note…"}" ${dis}>${esc(f.text)}</textarea>${when("at", "When")}`;
    } else {
      const dur = k.session
        ? `<div class="when dur"><span>Duration</span><input type="text" inputmode="text" data-field="dur" value="${esc(f.dur)}" placeholder="1h 20m" ${dis} aria-label="Duration"></div>`
        : "";
      fields = `<div class="fields">${when("at", k.session ? "Start" : "When")}${k.session ? when("end", "End", true) + dur : ""}
        ${f.kind === "bottle" ? `<label class="amount"><span>Amount</span><input type="number" min="0" max="2000" step="5" inputmode="numeric" data-field="amount" value="${esc(f.amount)}" data-focus ${dis}><em>mL</em></label>` : ""}
        ${f.kind === "feeding" ? `<div class="toggles">${toggle("left", "Left")}${toggle("right", "Right")}</div>` : ""}
        ${f.kind === "diaper" ? `<div class="toggles">${toggle("wet", "Wet")}${toggle("pooped", "Poopy")}</div>` : ""}
      </div>
      <textarea data-field="text" rows="1" placeholder="Note (optional)" ${dis}>${esc(f.text)}</textarea>`;
    }
    const title = f.mode === "add" ? `New ${k.label.toLowerCase()}` : `Edit ${k.label.toLowerCase()}`;
    return `<form class="entry-form${f.end ? " has-end" : ""}" data-form="entry" style="--c:${k.color}">
      <div class="ftitle"><i></i>${esc(title)}${k.session ? `<small class="running">no end: still running</small>` : ""}</div>
      ${fields}
      <div class="row"><span class="grow"></span>
        <button type="button" class="btn" data-act="cancel" ${dis}>Cancel</button>
        <button type="submit" class="btn primary" ${dis}>${f.saving ? `<span class="spinner"></span>` : f.mode === "add" ? "Add" : "Save"}</button>
      </div>
      ${f.error ? `<div class="err">${esc(f.error)}</div>` : ""}
    </form>`;
  }

  _entry(e) {
    const id = esc(e.id);
    if (this._form?.mode === "edit" && this._form.id === e.id) return `<li class="entry editing">${this._entryForm(this._form)}</li>`;
    const k = KINDS[e.kind] ?? KINDS.comment;
    const color = e.kind === "diaper" && e.pooped ? C.poopy : k.color;
    const open = this._menu === e.id || this._confirm === e.id;
    const busy = this._busy === e.id;
    const tools =
      this._confirm === e.id
        ? `<span class="ask">Delete?</span>
           <button class="btn danger" data-act="delete" data-id="${id}" ${busy ? "disabled" : ""}>${busy ? `<span class="spinner"></span>` : "Delete"}</button>
           <button class="btn" data-act="keep" data-id="${id}">Keep</button>`
        : `<button class="tool" data-act="edit" data-id="${id}">Edit</button>
           <button class="tool del" data-act="ask" data-id="${id}">Delete</button>`;
    const { title, sub } = this._summary(e);
    const photo =
      e.kind === "photo"
        ? `<button class="photo" data-act="photo" data-id="${id}" title="Open the photo"${
            e.photo?.width ? ` style="aspect-ratio:${e.photo.width}/${e.photo.height}"` : ""
          }><img data-photo="${id}" alt="${esc(e.text || "Photo")}" loading="lazy"></button>`
        : "";
    const when =
      this._o.link && !this._o.day
        ? `<button class="time" data-act="day" data-day="${esc(e.date)}" title="Open this day">${esc(sub)}</button>`
        : `<span class="time">${esc(sub)}</span>`;
    return `<li class="entry kind-${esc(e.kind)}${open ? " open" : ""}" style="--c:${color}">
      <div class="meta">${title ? `<span class="etitle">${esc(title)}</span>` : ""}${when}
        <span class="tools">${tools}</span>
        <button class="more" data-act="menu" data-id="${id}" aria-label="Edit or delete" title="Edit or delete">⋯</button>
      </div>
      ${photo}
      ${e.text ? `<div class="text${title ? " aside" : ""}">${esc(e.text)}</div>` : ""}
      ${this._rowError?.id === e.id ? `<div class="err">${esc(this._rowError.text)}</div>` : ""}
    </li>`;
  }

  _addBox() {
    if (!this._o.add) return "";
    if (this._form?.mode === "add" && !this._form.quick) return `<div class="adding">${this._entryForm(this._form)}</div>`;
    const tz = this._tz;
    const todayDate = haToday(tz);
    const day = this._o.day;
    const placeholder =
      !day || day === todayDate
        ? "How was today? Write a note…"
        : `A note for ${parseDate(day).toLocaleDateString(this._lang, { weekday: "long", day: "numeric", month: "long" })}…`;
    const saving = this._form?.quick && this._form.saving;
    return `<form class="note${this._note.trim() ? " has-text" : ""}" data-form="note">
      <textarea data-field="text" data-form="note" rows="1" placeholder="${esc(placeholder)}" ${saving ? "disabled" : ""} aria-label="New note">${esc(this._note)}</textarea>
      <div class="row">
        <span class="addlabel">Add</span>
        ${ADD_KINDS.filter((k) => k !== "feeding" || this._ctx?.baby?.settings?.breastfeeding !== false)
          .map((k) => `<button type="button" class="chip" data-act="new" data-kind="${k}" style="--c:${KINDS[k].color}"><i></i>${KINDS[k].label}</button>`).join("")}
        <button type="button" class="chip" data-act="pick" style="--c:${KINDS.photo.color}" title="Add photos (or drop them here)"><i></i>Photo</button>
        <input type="file" id="files" accept="image/*,.heic,.heif" multiple hidden>
        <span class="grow"></span>
        <button type="submit" class="btn primary send" ${saving ? "disabled" : ""}>${saving ? `<span class="spinner"></span>` : "Add note"}</button>
      </div>
      ${this._uploading ? `<div class="uploading"><span class="spinner"></span> Adding ${this._uploading} photo${this._uploading === 1 ? "" : "s"}…</div>` : ""}
      ${this._noteError ? `<div class="err">${esc(this._noteError)}</div>` : ""}
      <div class="drophint">Drop photos to add them${this._o.day ? "" : " (dated by the photo)"}</div>
    </form>`;
  }

  _render() {
    if (!this._o || !this._entries) return;
    // Keep focus and caret across re-renders (app syncs).
    const active = this.shadowRoot.activeElement;
    const keep = active?.dataset?.field
      ? { field: active.dataset.field, form: active.closest("form")?.dataset.form, s: active.selectionStart, e: active.selectionEnd }
      : null;

    const o = this._o;
    let entries = this._entries;
    let fold = "";
    if (o.fold) {
      const hidden = entries.filter((e) => !o.fold.includes(e.kind)).length;
      if (!SHOW_ALL) entries = entries.filter((e) => o.fold.includes(e.kind));
      if (hidden)
        fold = `<button class="fold" data-act="fold" aria-expanded="${SHOW_ALL}">${
          SHOW_ALL ? `Only notes and photos` : `Show all entries <span class="count">${hidden} more: feeds, sleeps, diapers</span>`
        }<span class="chev">${SHOW_ALL ? "▴" : "▾"}</span></button>`;
    }
    let list = "";
    if (!entries.length) list = o.empty ? `<div class="empty">${esc(this._entries.length ? o.emptyFolded ?? o.empty : o.empty)}</div>` : "";
    else if (o.groups) {
      const groups = [];
      for (const e of entries) {
        const g = groups[groups.length - 1];
        if (g && g.date === e.date) g.items.push(e);
        else groups.push({ date: e.date, items: [e] });
      }
      list = groups.map((g) => `<section>${this._dayHead(g.date)}<ul>${g.items.map((e) => this._entry(e)).join("")}</ul></section>`).join("");
    } else list = `<ul>${entries.map((e) => this._entry(e)).join("")}</ul>`;

    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}${STYLE}</style>${this._addBox()}${list}${fold}
      <div id="lightbox" class="lightbox" data-act="close" hidden><img alt="Photo"><button class="close" data-act="close" aria-label="Close">×</button></div>`;
    this._showPhotos();
    this.shadowRoot.querySelectorAll("textarea").forEach(autosize);
    if (keep) {
      const el = this.shadowRoot.querySelector(`form[data-form="${keep.form}"] [data-field="${keep.field}"]`);
      if (el && !el.disabled) {
        el.focus();
        try {
          el.setSelectionRange(keep.s, keep.e);
        } catch {
          /* date and number inputs have no selection */
        }
      }
    }
  }
}

function autosize(ta) {
  ta.style.height = "auto";
  ta.style.height = `${Math.min(ta.scrollHeight + 2, 320)}px`;
}

const STYLE = `
  :host { display:block; --note:${C.note}; }
  ul { list-style:none; margin:0; padding:0 0 0 18px; position:relative; }
  ul::before { content:""; position:absolute; left:5px; top:10px; bottom:10px; width:2px; border-radius:1px;
    background:color-mix(in srgb, var(--secondary-text-color) 22%, transparent); }
  .entry { position:relative; padding:7px 0 9px 10px; }
  .entry::before { content:""; position:absolute; left:-17px; top:12px; width:10px; height:10px; border-radius:50%;
    background:var(--c); box-shadow:0 0 0 3px var(--card-background-color, white); }
  .meta { display:flex; align-items:baseline; gap:4px 10px; min-height:24px; flex-wrap:wrap; }
  .etitle { font-size:14px; font-weight:500; }
  .time { font-size:12px; color:var(--secondary-text-color); font-variant-numeric:tabular-nums; letter-spacing:.01em;
    border:0; background:none; padding:0; font-family:inherit; }
  button.time { cursor:pointer; }
  button.time:hover { color:var(--primary-color); }
  .kind-comment .meta { align-items:center; }
  .text { white-space:pre-wrap; overflow-wrap:anywhere; font-size:15px; line-height:1.5; margin-top:1px; }
  .text.aside { font-size:13px; color:var(--secondary-text-color); font-style:italic; }
  .tools { display:none; align-items:center; gap:6px; margin-left:auto; font-size:13px; }
  .entry.open .tools, .entry:hover .tools { display:inline-flex; }
  .entry.open .more { display:none; }
  .tool { border:0; background:none; color:var(--primary-color); font:inherit; font-size:13px; cursor:pointer; padding:2px 6px; border-radius:6px; }
  .tool:hover { background:var(--secondary-background-color); }
  .tool.del { color:var(--secondary-text-color); }
  .tool.del:hover { color:var(--error-color, #db4437); }
  .more { margin-left:auto; border:0; background:none; color:var(--secondary-text-color); font-size:18px; line-height:1; cursor:pointer;
    width:28px; height:24px; border-radius:6px; display:none; }
  .more:hover { background:var(--secondary-background-color); }
  @media (hover: none) { .more { display:inline-block; } .entry:hover .tools { display:none; } .entry.open .tools { display:inline-flex; } }
  .ask { color:var(--secondary-text-color); font-size:13px; }
  .btn.danger { color:var(--error-color, #db4437); border-color:color-mix(in srgb, var(--error-color, #db4437) 50%, transparent); }
  .btn.primary { background:var(--primary-color); color:var(--text-primary-color, white); border-color:var(--primary-color); min-width:64px; }
  .btn.primary:hover:not([disabled]) { background:var(--primary-color); filter:brightness(1.08); }
  .btn .spinner { width:12px; height:12px; vertical-align:middle; border-top-color:currentColor; }
  .err { color:var(--error-color, #db4437); font-size:13px; margin-top:6px; }
  .empty { color:var(--secondary-text-color); font-size:14px; padding:4px 0 8px; }
  section { margin-bottom:14px; }
  section ul { margin-left:22px; }
  .dayhead { display:flex; align-items:center; gap:12px; border:0; background:none; padding:4px 0 6px; color:inherit; font:inherit;
    text-align:left; width:100%; }
  button.dayhead { cursor:pointer; }
  button.dayhead:hover .dname b { color:var(--primary-color); }
  .badge { width:44px; height:44px; border-radius:12px; display:flex; flex-direction:column; align-items:center; justify-content:center; flex:none;
    background:color-mix(in srgb, var(--note) 22%, var(--card-background-color, white)); line-height:1; }
  .badge b { font-size:18px; font-weight:600; }
  .badge small { font-size:11px; color:var(--secondary-text-color); margin-top:2px; text-transform:uppercase; letter-spacing:.04em; }
  .dname { display:flex; flex-direction:column; line-height:1.25; }
  .dname b { font-size:15px; font-weight:500; }
  .dname small { font-size:12px; color:var(--secondary-text-color); }
  .chev { margin-left:auto; color:var(--secondary-text-color); font-size:20px; opacity:.6; }
  form { display:flex; flex-direction:column; gap:8px; }
  form .row { display:flex; flex-wrap:wrap; align-items:center; gap:6px 8px; }
  .grow { flex:1; }
  textarea { width:100%; resize:none; font-size:15px; line-height:1.5; min-height:38px; overflow:auto; }
  input[type="datetime-local"], input[type="number"] { color-scheme:light dark; }
  .note { background:var(--secondary-background-color); border:1px solid var(--divider-color); border-radius:14px;
    padding:10px 12px; margin:4px 0 14px; }
  .note textarea { border:0; background:none; padding:4px 2px; box-shadow:none; outline:none; }
  .note .send { display:none; }
  .note.has-text .send { display:inline-block; }
  .addlabel { font-size:12px; color:var(--secondary-text-color); margin-right:2px; }
  .chip { display:inline-flex; align-items:center; gap:6px; border:1px solid var(--divider-color); background:var(--card-background-color);
    color:var(--primary-text-color); font:inherit; font-size:13px; border-radius:16px; padding:3px 10px; cursor:pointer; }
  .chip:hover { border-color:var(--c); background:color-mix(in srgb, var(--c) 14%, var(--card-background-color)); }
  .chip i { width:9px; height:9px; border-radius:50%; background:var(--c); }
  .adding { margin:4px 0 14px; }
  .entry-form { border:1px solid var(--divider-color); border-left:3px solid var(--c); border-radius:14px; padding:10px 12px;
    background:var(--secondary-background-color); }
  .editing { padding-left:0; }
  .editing::before { display:none; }
  .ftitle { display:flex; align-items:center; gap:8px; font-weight:500; font-size:14px; }
  .ftitle i { width:10px; height:10px; border-radius:50%; background:var(--c); }
  .ftitle small { font-weight:400; color:var(--secondary-text-color); font-size:12px; }
  .fields { display:flex; flex-wrap:wrap; gap:8px 14px; align-items:flex-end; }
  .when, .amount { display:flex; flex-direction:column; gap:3px; font-size:12px; color:var(--secondary-text-color); position:relative; }
  .when input, .amount input { font-size:14px; padding:5px 7px; }
  .when .now { font-size:12px; margin-left:4px; }
  .has-end .running, .has-end .now { display:none; }
  .amount { flex-direction:column; }
  .amount input { width:90px; padding-right:30px; -moz-appearance:textfield; appearance:textfield; }
  .amount input::-webkit-inner-spin-button, .amount input::-webkit-outer-spin-button { -webkit-appearance:none; margin:0; }
  .amount em { position:absolute; right:8px; bottom:7px; font-style:normal; font-size:12px; }
  .toggles { display:inline-flex; gap:6px; }
  .toggle { border:1px solid var(--divider-color); background:var(--card-background-color); color:var(--primary-text-color);
    font:inherit; font-size:13px; border-radius:16px; padding:5px 14px; cursor:pointer; }
  .toggle.on { background:var(--c); border-color:var(--c); color:#fff; font-weight:500; }
  .kind-comment { background:color-mix(in srgb, var(--note) 13%, var(--card-background-color, white)); border-radius:12px;
    padding:9px 12px 10px; margin:4px 0 6px 6px; border:1px solid color-mix(in srgb, var(--note) 30%, transparent); }
  .kind-comment::before { left:-23px; top:16px; width:12px; height:12px; }
  .kind-comment .text { font-size:16px; }
  .kind-photo::before { top:14px; }
  .photo { display:block; border:0; padding:0; margin:6px 0 4px; background:var(--secondary-background-color); border-radius:12px; overflow:hidden;
    cursor:zoom-in; width:min(100%, 360px); max-height:360px; }
  .photo img { display:block; width:100%; height:100%; object-fit:cover; }
  .photo img.broken { visibility:hidden; }
  .lightbox { position:fixed; inset:0; z-index:10; background:rgba(0,0,0,.85); display:flex; align-items:center; justify-content:center; cursor:zoom-out; }
  .lightbox[hidden] { display:none; }
  .lightbox img { max-width:96vw; max-height:92vh; object-fit:contain; border-radius:6px; }
  .lightbox .close { position:absolute; top:12px; right:16px; border:0; background:none; color:#fff; font-size:34px; cursor:pointer; }
  .fold { display:flex; align-items:center; gap:8px; width:100%; border:1px dashed var(--divider-color); background:none; border-radius:12px;
    padding:8px 12px; margin-top:6px; color:var(--primary-color); font:inherit; font-size:14px; cursor:pointer; }
  .fold .count { color:var(--secondary-text-color); font-size:13px; }
  .fold .chev { margin-left:auto; }
  .fold:hover { background:var(--secondary-background-color); }
  .uploading { font-size:13px; color:var(--secondary-text-color); display:flex; align-items:center; gap:8px; }
  .drophint { display:none; }
  :host([dropping]) .note { border-style:dashed; border-width:2px; border-color:var(--primary-color); }
  :host([dropping]) .drophint { display:block; text-align:center; font-size:14px; color:var(--primary-color); padding:6px 0; }
  .dur input { width:96px; }
  @media (max-width: 480px) { .addlabel { display:none; } .fields { flex-direction:column; align-items:stretch; } .when input { width:100%; } }
`;

if (!customElements.get("junior-journal")) customElements.define("junior-journal", JuniorJournal);
