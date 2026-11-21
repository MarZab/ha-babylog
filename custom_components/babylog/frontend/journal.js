// <junior-journal>: the journal (the app's comment entries) as one component,
// used by the Day tab (one day) and the Journal tab (every day). It draws the
// entries on a timeline, grouped by day when they span several, with a writing
// box, and does add / edit / delete itself (babylog/comment/*). After a change
// it fires `journal-changed` so its owner reloads its data.
//
//   el.ctx = ctx                      // the tab's ctx (ws, lang, hass, open)
//   el.entries = [{id, at, date, text}] (newest first or oldest first, as shown)
//   el.options = {
//     day: "YYYY-MM-DD" | null,       // one day: times only, writing adds to that day
//     compose: "top" | "bottom" | null,
//     groups: true,                   // day headers (several days)
//     link: true,                     // day headers / times open the Day tab
//     empty: "text when there are no entries",
//   }
//
// Times are Home Assistant's local time, shown and sent (without a zone).

import { BASE_STYLE, C, esc, isoDate, parseDate } from "./common.js";

/** Parts of an ISO time in Home Assistant's zone. */
function parts(iso, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz || undefined, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** "YYYY-MM-DD" today in Home Assistant's zone. */
export const haToday = (tz) => parts(new Date().toISOString(), tz).date;

class JuniorJournal extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._edit = null; // {id, text, date, time, saving, error}
    this._menu = null; // entry id with its actions open
    this._confirm = null; // entry id asking "delete?"
    this._draft = { text: "", time: "", date: "" };
    this._composeError = null;
    this._saving = false;
    this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
    this.shadowRoot.addEventListener("input", (ev) => this._onInput(ev));
    this.shadowRoot.addEventListener("keydown", (ev) => this._onKey(ev));
    this.shadowRoot.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (ev.target.classList.contains("compose")) this._add();
      else this._save();
    });
  }

  set ctx(ctx) {
    this._ctx = ctx;
  }
  set options(o) {
    this._o = { compose: null, groups: false, link: true, ...o };
    this._render();
  }
  set entries(entries) {
    this._entries = entries ?? [];
    if (this._edit && !this._entries.some((e) => e.id === this._edit.id)) this._edit = null;
    this._render();
  }

  get _tz() {
    return this._ctx?.hass?.config?.time_zone;
  }
  get _lang() {
    return this._ctx?.lang ?? navigator.language;
  }

  _time(iso) {
    return new Date(iso).toLocaleTimeString(this._lang, { hour: "2-digit", minute: "2-digit", timeZone: this._tz || undefined });
  }

  _changed() {
    this.dispatchEvent(new CustomEvent("journal-changed", { bubbles: true, composed: true }));
  }

  _err(err) {
    if (err?.code === "not_found") return "This entry no longer exists (deleted in the app?).";
    return err?.message ?? String(err);
  }

  // MARK: writes

  async _add() {
    const text = this._draft.text.trim();
    if (!text || this._saving) return;
    const tz = this._tz;
    const now = parts(new Date().toISOString(), tz);
    const date = this._o.day ?? (this._draft.date || now.date);
    const time = this._draft.time || (date === now.date ? now.time : "12:00");
    this._saving = true;
    this._composeError = null;
    this._render();
    try {
      await this._ctx.ws("babylog/comment/add", { text, at: `${date}T${time}` });
      this._draft = { text: "", time: "", date: "" };
      this._changed();
    } catch (err) {
      this._composeError = this._err(err);
    }
    this._saving = false;
    this._render();
  }

  async _save() {
    const e = this._edit;
    if (!e || e.saving) return;
    const entry = this._entries.find((x) => x.id === e.id);
    const text = e.text.trim();
    if (!text) {
      e.error = "The entry can't be empty.";
      return this._render();
    }
    const data = { entry_id: e.id };
    if (text !== entry?.text) data.text = text;
    const was = parts(entry.at, this._tz);
    if (e.date !== was.date || e.time !== was.time) data.at = `${e.date}T${e.time}`;
    if (Object.keys(data).length === 1) {
      this._edit = null;
      return this._render();
    }
    e.saving = true;
    e.error = null;
    this._render();
    try {
      await this._ctx.ws("babylog/comment/update", data);
      this._edit = null;
      this._changed();
    } catch (err) {
      e.saving = false;
      e.error = this._err(err);
    }
    this._render();
  }

  async _delete(id) {
    this._busy = id;
    this._render();
    try {
      await this._ctx.ws("babylog/comment/delete", { entry_id: id });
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
    const { act, id, day } = el.dataset;
    if (act === "day") return this._ctx.open("day", day);
    if (act === "menu") this._menu = this._menu === id ? null : id;
    else if (act === "edit") {
      const entry = this._entries.find((x) => x.id === id);
      this._edit = { id, text: entry.text, ...parts(entry.at, this._tz), saving: false, error: null };
      this._menu = this._confirm = null;
      this._render();
      const ta = this.shadowRoot.querySelector("form.edit textarea");
      ta?.focus();
      ta?.setSelectionRange(ta.value.length, ta.value.length);
      return;
    } else if (act === "cancel") this._edit = null;
    else if (act === "ask") this._confirm = id;
    else if (act === "keep") this._confirm = this._menu = null;
    else if (act === "delete") return this._delete(id);
    this._render();
  }

  _onInput(ev) {
    const { field, form } = ev.target.dataset;
    if (!field) return;
    const target = form === "edit" ? this._edit : this._draft;
    if (target) target[field] = ev.target.value;
    if (form !== "edit" && field === "text") {
      autosize(ev.target);
      this.shadowRoot.querySelector("form.compose")?.classList.toggle("has-text", !!ev.target.value.trim());
    }
    if (form === "edit" && field === "text") autosize(ev.target);
  }

  _onKey(ev) {
    const form = ev.target.closest("form");
    if (!form) return;
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      form.requestSubmit();
    } else if (ev.key === "Escape" && form.classList.contains("edit")) {
      this._edit = null;
      this._render();
    }
  }

  // MARK: render

  _dayHead(date) {
    const lang = this._lang;
    const d = parseDate(date);
    const today = haToday(this._tz);
    const diff = Math.round((parseDate(today) - d) / 86400000);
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
    const month = d.toLocaleDateString(lang, { month: "short", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
    const inner = `<span class="badge"><b>${d.getDate()}</b><small>${esc(month)}</small></span>
      <span class="dname"><b>${esc(rel || weekday)}</b>${rel ? `<small>${esc(weekday)}</small>` : ""}</span>`;
    return this._o.link
      ? `<button class="dayhead" data-act="day" data-day="${esc(date)}" title="Open this day">${inner}<span class="chev">›</span></button>`
      : `<div class="dayhead">${inner}</div>`;
  }

  _entry(e) {
    const id = esc(e.id);
    if (this._edit?.id === e.id) {
      const ed = this._edit, dis = ed.saving ? "disabled" : "";
      return `<li class="entry editing"><form class="edit">
        <textarea data-field="text" data-form="edit" rows="2" ${dis} aria-label="Entry">${esc(ed.text)}</textarea>
        <div class="row">
          ${this._o.day ? "" : `<input type="date" data-field="date" data-form="edit" value="${esc(ed.date)}" ${dis} aria-label="Date">`}
          <input type="time" data-field="time" data-form="edit" value="${esc(ed.time)}" ${dis} aria-label="Time">
          <span class="grow"></span>
          <button type="button" class="btn" data-act="cancel" ${dis}>Cancel</button>
          <button type="submit" class="btn primary" ${dis}>${ed.saving ? `<span class="spinner"></span>` : "Save"}</button>
        </div>
        ${ed.error ? `<div class="err">${esc(ed.error)}</div>` : ""}
      </form></li>`;
    }
    const open = this._menu === e.id || this._confirm === e.id;
    const busy = this._busy === e.id;
    const tools =
      this._confirm === e.id
        ? `<span class="ask">Delete?</span>
           <button class="btn danger" data-act="delete" data-id="${id}" ${busy ? "disabled" : ""}>${busy ? `<span class="spinner"></span>` : "Delete"}</button>
           <button class="btn" data-act="keep" data-id="${id}">Keep</button>`
        : `<button class="tool" data-act="edit" data-id="${id}" title="Edit">Edit</button>
           <button class="tool del" data-act="ask" data-id="${id}" title="Delete">Delete</button>`;
    const time = this._time(e.at);
    return `<li class="entry${open ? " open" : ""}">
      <div class="meta">${
        this._o.link && !this._o.day
          ? `<button class="time" data-act="day" data-day="${esc(e.date)}" title="Open this day">${esc(time)}</button>`
          : `<span class="time">${esc(time)}</span>`
      }
        <span class="tools">${tools}</span>
        <button class="more" data-act="menu" data-id="${id}" aria-label="Edit or delete" title="Edit or delete">⋯</button>
      </div>
      <div class="text">${esc(e.text)}</div>
      ${this._rowError?.id === e.id ? `<div class="err">${esc(this._rowError.text)}</div>` : ""}
    </li>`;
  }

  _compose() {
    const o = this._o;
    if (!o.compose) return "";
    const tz = this._tz;
    const today = haToday(tz);
    const day = o.day;
    const placeholder =
      !day || day === today
        ? "How was today? Write a note…"
        : `A note for ${parseDate(day).toLocaleDateString(this._lang, { weekday: "long", day: "numeric", month: "long" })}…`;
    const nowTime = parts(new Date().toISOString(), tz).time;
    const time = this._draft.time || (day && day !== today ? "12:00" : nowTime);
    const dis = this._saving ? "disabled" : "";
    return `<form class="compose${this._draft.text.trim() ? " has-text" : ""}">
      <textarea data-field="text" rows="1" placeholder="${esc(placeholder)}" ${dis} aria-label="New journal entry">${esc(this._draft.text)}</textarea>
      <div class="row">
        ${day ? "" : `<input type="date" data-field="date" value="${esc(this._draft.date || today)}" max="${today}" ${dis} aria-label="Date">`}
        <input type="time" data-field="time" value="${esc(time)}" ${dis} aria-label="Time">
        <span class="hint">Ctrl + Enter</span>
        <span class="grow"></span>
        <button type="submit" class="btn primary" ${dis}>${this._saving ? `<span class="spinner"></span>` : "Add"}</button>
      </div>
      ${this._composeError ? `<div class="err">${esc(this._composeError)}</div>` : ""}
    </form>`;
  }

  _render() {
    if (!this._o || !this._entries) return;
    // Keep the writing box's focus and caret across re-renders (app syncs).
    const active = this.shadowRoot.activeElement;
    const keep = active?.dataset?.field ? { field: active.dataset.field, form: active.dataset.form ?? "", s: active.selectionStart, e: active.selectionEnd } : null;

    const o = this._o;
    let list = "";
    if (!this._entries.length) list = o.empty ? `<div class="empty">${esc(o.empty)}</div>` : "";
    else if (o.groups) {
      const groups = [];
      for (const e of this._entries) {
        const g = groups[groups.length - 1];
        if (g && g.date === e.date) g.items.push(e);
        else groups.push({ date: e.date, items: [e] });
      }
      list = groups.map((g) => `<section>${this._dayHead(g.date)}<ul>${g.items.map((e) => this._entry(e)).join("")}</ul></section>`).join("");
    } else list = `<ul>${this._entries.map((e) => this._entry(e)).join("")}</ul>`;

    const compose = this._compose();
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}${STYLE}</style>
      ${o.compose === "top" ? compose : ""}${list}${o.compose === "bottom" ? compose : ""}`;
    this.shadowRoot.querySelectorAll("textarea").forEach(autosize);
    if (keep) {
      const sel = `[data-field="${keep.field}"]${keep.form ? `[data-form="${keep.form}"]` : ":not([data-form])"}`;
      const el = this.shadowRoot.querySelector(sel);
      if (el && !el.disabled) {
        el.focus();
        try {
          el.setSelectionRange(keep.s, keep.e);
        } catch {
          /* date and time inputs have no selection */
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
  :host { display:block; --dot:${C.note}; }
  ul { list-style:none; margin:0; padding:0 0 0 18px; position:relative; }
  ul::before { content:""; position:absolute; left:5px; top:10px; bottom:10px; width:2px; border-radius:1px;
    background:color-mix(in srgb, var(--dot) 45%, transparent); }
  .entry { position:relative; padding:8px 0 10px 10px; }
  .entry::before { content:""; position:absolute; left:-17px; top:13px; width:10px; height:10px; border-radius:50%;
    background:var(--dot); box-shadow:0 0 0 3px var(--card-background-color, white); }
  .meta { display:flex; align-items:center; gap:8px; min-height:24px; }
  .time { font-size:12px; color:var(--secondary-text-color); font-variant-numeric:tabular-nums; letter-spacing:.02em;
    border:0; background:none; padding:0; font-family:inherit; }
  button.time { cursor:pointer; }
  button.time:hover { color:var(--primary-color); }
  .text { white-space:pre-wrap; overflow-wrap:anywhere; font-size:15px; line-height:1.5; margin-top:1px; }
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
  .entry:hover .more { display:none; }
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
    background:color-mix(in srgb, var(--dot) 22%, var(--card-background-color, white)); line-height:1; }
  .badge b { font-size:18px; font-weight:600; }
  .badge small { font-size:11px; color:var(--secondary-text-color); margin-top:2px; text-transform:uppercase; letter-spacing:.04em; }
  .dname { display:flex; flex-direction:column; line-height:1.25; }
  .dname b { font-size:15px; font-weight:500; }
  .dname small { font-size:12px; color:var(--secondary-text-color); }
  .chev { margin-left:auto; color:var(--secondary-text-color); font-size:20px; opacity:.6; }
  form { display:flex; flex-direction:column; gap:8px; }
  form .row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
  .grow { flex:1; }
  textarea { width:100%; resize:none; font-size:15px; line-height:1.5; min-height:40px; overflow:auto; }
  input[type="date"], input[type="time"] { color-scheme:light dark; }
  .compose { background:color-mix(in srgb, var(--dot) 9%, var(--card-background-color, white)); border:1px solid
    color-mix(in srgb, var(--dot) 35%, var(--divider-color)); border-radius:14px; padding:10px 12px; margin:4px 0 14px; }
  .compose textarea { border:0; background:none; padding:4px 2px; box-shadow:none; outline:none; }
  .compose .row { display:none; }
  .compose.has-text .row, .compose:focus-within .row { display:flex; }
  .compose input { padding:4px 6px; font-size:13px; }
  .hint { font-size:12px; color:var(--secondary-text-color); }
  .editing form { background:var(--secondary-background-color); border-radius:12px; padding:10px; }
  .editing textarea { background:var(--card-background-color); }
  @media (max-width: 480px) { .hint { display:none; } }
`;

if (!customElements.get("junior-journal")) customElements.define("junior-journal", JuniorJournal);
