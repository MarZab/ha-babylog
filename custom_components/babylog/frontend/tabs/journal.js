// Journal tab: every journal entry (the app's comments), newest first, grouped
// by day. Infinite scroll to the oldest entry; each entry opens its Day and can
// be edited (text, time) or deleted in place.
//
// Data: babylog/journal (pages of 30, `next` cursor), babylog/comment/update,
// babylog/comment/delete. Drafts of open edits live in `_edits` (by entry id),
// so a re-render (next page, app sync) keeps them.

import { BASE_STYLE, C, JuniorTab, esc, isoDate, pad, parseDate, timeOf } from "../common.js";

const PAGE = 30;

/** ISO timestamp -> the value of a datetime-local input in Home Assistant's
 *  time zone (the API reads a zoneless `at` as HA's local time). */
const localInput = (iso, tz) => {
  const d = new Date(iso);
  try {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", { timeZone: tz || undefined, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]),
    );
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  } catch {
    return `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
};

/** Newest first, like the API (by time, then id). */
const newestFirst = (a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : new Date(b.at) - new Date(a.at));

class JournalTab extends JuniorTab {
  constructor() {
    super();
    this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
    this.shadowRoot.addEventListener("input", (ev) => this._onInput(ev));
    this.shadowRoot.addEventListener("keydown", (ev) => this._onKey(ev));
  }

  disconnectedCallback() {
    this._observer?.disconnect();
  }

  connectedCallback() {
    this._observe();
  }

  // MARK: data

  load() {
    this._gen = (this._gen ?? 0) + 1;
    this._entries = null; // null = first page not loaded yet
    this._next = null;
    this._error = null;
    this._moreError = null;
    this._loading = false;
    this._edits = {}; // id -> {text, at, saving, error}
    this._confirm = null; // id of the entry asking "delete?"
    this._busy = {}; // id -> true while deleting
    this._rowError = {}; // id -> delete error
    this._render();
    this._fetchFirst();
  }

  /** The app synced: reload the first page (as many entries as are shown, up to 100), keep the rest and the open edits. */
  refresh() {
    if (!this._entries) return this.load();
    this._fetchFirst(true);
  }

  async _fetchFirst(keep = false) {
    const gen = this._gen;
    const limit = keep ? Math.min(100, Math.max(PAGE, this._entries.length)) : PAGE;
    try {
      const res = await this.ctx.ws("babylog/journal", { limit });
      if (gen !== this._gen) return;
      let entries = res.entries;
      let next = res.next;
      if (keep && res.next && this._entries.length > entries.length) {
        // Keep the older pages already loaded (after the reloaded page's last entry).
        const last = entries[entries.length - 1];
        const older = this._entries.filter((e) => newestFirst(last, e) < 0);
        if (older.length) {
          entries = entries.concat(older);
          next = this._next;
        }
      }
      this._entries = entries;
      this._next = next;
      this._error = null;
      for (const id of Object.keys(this._edits)) if (!entries.some((e) => e.id === id)) delete this._edits[id];
    } catch (err) {
      if (gen !== this._gen) return;
      if (!keep) this._error = err.message ?? String(err);
    }
    this._render();
  }

  async _fetchMore() {
    if (this._loading || !this._next || !this._entries) return;
    const gen = this._gen;
    this._loading = true;
    this._moreError = null;
    this._renderFoot();
    try {
      const res = await this.ctx.ws("babylog/journal", { before: this._next, limit: PAGE });
      if (gen !== this._gen) return;
      const seen = new Set(this._entries.map((e) => e.id));
      this._entries = this._entries.concat(res.entries.filter((e) => !seen.has(e.id)));
      this._next = res.next;
    } catch (err) {
      if (gen !== this._gen) return;
      this._moreError = err.message ?? String(err);
    } finally {
      if (gen === this._gen) this._loading = false;
    }
    if (gen !== this._gen) return;
    this._render();
  }

  async _save(id) {
    const entry = this._entries.find((e) => e.id === id);
    const draft = this._edits[id];
    if (!entry || !draft || draft.saving) return;
    const text = draft.text.trim();
    if (!text) {
      draft.error = "The entry can't be empty.";
      return this._render();
    }
    const data = { entry_id: id };
    if (text !== entry.text) data.text = text;
    if (draft.at !== localInput(entry.at, this._tz)) {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(draft.at)) {
        draft.error = "Pick a date and time.";
        return this._render();
      }
      data.at = draft.at; // HA's local time (no zone)
    }
    if (Object.keys(data).length === 1) {
      delete this._edits[id];
      return this._render();
    }
    draft.saving = true;
    draft.error = null;
    this._render();
    const gen = this._gen;
    try {
      const updated = await this.ctx.ws("babylog/comment/update", data);
      if (gen !== this._gen) return;
      delete this._edits[id];
      let entries = this._entries.filter((e) => e.id !== id);
      // Moved before the oldest loaded entry while older pages exist: it comes back with them.
      const last = entries[entries.length - 1];
      if (!(this._next && last && newestFirst(last, updated) > 0)) entries = entries.concat(updated).sort(newestFirst);
      this._entries = entries;
    } catch (err) {
      if (gen !== this._gen) return;
      draft.saving = false;
      draft.error = this._errText(err);
    }
    this._render();
  }

  async _delete(id) {
    if (this._busy[id]) return;
    this._busy[id] = true;
    delete this._rowError[id];
    this._render();
    const gen = this._gen;
    try {
      await this.ctx.ws("babylog/comment/delete", { entry_id: id });
      if (gen !== this._gen) return;
      this._entries = this._entries.filter((e) => e.id !== id);
      delete this._edits[id];
      if (this._confirm === id) this._confirm = null;
    } catch (err) {
      if (gen !== this._gen) return;
      this._rowError[id] = this._errText(err);
    } finally {
      if (gen === this._gen) delete this._busy[id];
    }
    this._render();
  }

  get _tz() {
    return this.ctx.hass?.config?.time_zone;
  }

  _errText(err) {
    if (err?.code === "not_found") return "This entry no longer exists (deleted in the app?).";
    return `Couldn't save: ${err?.message ?? err}`;
  }

  // MARK: events

  _onClick(ev) {
    const el = ev.target.closest("[data-act]");
    if (!el || el.disabled) return;
    const { act, id, day } = el.dataset;
    const entry = id && this._entries?.find((e) => e.id === id);
    switch (act) {
      case "day":
        this.ctx.open("day", day);
        return;
      case "edit":
        if (!entry) return;
        this._edits[id] = { text: entry.text, at: localInput(entry.at, this._tz), saving: false, error: null };
        this._confirm = null;
        this._render();
        this._focus(id);
        return;
      case "cancel":
        delete this._edits[id];
        return this._render();
      case "save":
        return this._save(id);
      case "ask":
        this._confirm = id;
        return this._render();
      case "keep":
        this._confirm = null;
        return this._render();
      case "delete":
        return this._delete(id);
      case "retry":
        return this._entries ? this._fetchMore() : this.load();
    }
  }

  _onInput(ev) {
    const { field, id } = ev.target.dataset;
    const draft = id && this._edits?.[id];
    if (!draft || !field) return;
    draft[field] = ev.target.value;
  }

  _onKey(ev) {
    const id = ev.target.dataset?.id;
    if (!id || !this._edits?.[id]) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      delete this._edits[id];
      this._render();
    } else if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      this._save(id);
    }
  }

  _focus(id) {
    const ta = this.shadowRoot.querySelector(`textarea[data-id="${CSS.escape(id)}"]`);
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  // MARK: infinite scroll

  _observe() {
    const sentinel = this.shadowRoot.querySelector(".sentinel");
    if (!sentinel || !this.isConnected) return;
    if (!this._observer) {
      this._observer = new IntersectionObserver((items) => {
        if (items.some((i) => i.isIntersecting)) this._fetchMore();
      }, { rootMargin: "600px 0px" });
    }
    // Re-observing reports the current state again, so a sentinel that stays
    // in view after a page loaded fetches the next one.
    this._observer.disconnect();
    this._observer.observe(sentinel);
  }

  // MARK: render

  _dayLabel(date) {
    const lang = this.ctx.lang;
    const d = parseDate(date);
    const today = parseDate(isoDate(new Date()));
    const diff = Math.round((today - d) / 86400000);
    const long = d.toLocaleDateString(lang, {
      weekday: "long",
      day: "numeric",
      month: "long",
      ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
    });
    if (diff === 0 || diff === 1) {
      let rel;
      try {
        rel = new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-diff, "day");
      } catch {
        rel = diff ? "Yesterday" : "Today";
      }
      return `${rel.charAt(0).toLocaleUpperCase(lang) + rel.slice(1)} · ${long}`;
    }
    return long;
  }

  _entry(e) {
    const lang = this.ctx.lang;
    let time;
    try {
      time = new Date(e.at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", timeZone: this._tz || undefined });
    } catch {
      time = timeOf(e.at, lang);
    }
    const draft = this._edits[e.id];
    const id = esc(e.id);
    if (draft) {
      const dis = draft.saving ? "disabled" : "";
      return `<div class="entry editing">
        <textarea data-id="${id}" data-field="text" rows="${Math.min(10, Math.max(3, draft.text.split("\n").length + 1))}" ${dis}
          aria-label="Entry text">${esc(draft.text)}</textarea>
        <div class="editrow">
          <input type="datetime-local" data-id="${id}" data-field="at" value="${esc(draft.at)}" ${dis} aria-label="Date and time">
          <span class="grow"></span>
          <button class="btn" data-act="cancel" data-id="${id}" ${dis}>Cancel</button>
          <button class="btn primary" data-act="save" data-id="${id}" ${dis}>${draft.saving ? `<span class="spinner"></span>` : "Save"}</button>
        </div>
        ${draft.error ? `<div class="err">${esc(draft.error)}</div>` : ""}
      </div>`;
    }
    const busy = this._busy[e.id];
    const actions =
      this._confirm === e.id
        ? `<span class="ask">Delete this entry?</span>
           <button class="btn danger" data-act="delete" data-id="${id}" ${busy ? "disabled" : ""}>${busy ? `<span class="spinner"></span>` : "Delete"}</button>
           <button class="btn" data-act="keep" data-id="${id}" ${busy ? "disabled" : ""}>Keep</button>`
        : `<button class="link" data-act="edit" data-id="${id}">Edit</button>
           <button class="link del" data-act="ask" data-id="${id}">Delete</button>`;
    return `<div class="entry">
      <button class="time link" data-act="day" data-day="${esc(e.date)}" title="Open this day">${esc(time)}</button>
      <div class="text">${esc(e.text)}</div>
      <div class="actions${this._confirm === e.id ? " confirm" : ""}">${actions}</div>
      ${this._rowError[e.id] ? `<div class="err">${esc(this._rowError[e.id])}</div>` : ""}
    </div>`;
  }

  _foot() {
    if (this._moreError)
      return `<div class="foot err">Couldn't load more: ${esc(this._moreError)} <button class="link" data-act="retry">Retry</button></div>`;
    if (this._next) return `<div class="foot sentinel"><span class="spinner"></span></div>`;
    return this._entries.length ? `<div class="foot end">The first entry.</div>` : "";
  }

  _renderFoot() {
    const foot = this.shadowRoot.querySelector(".foot");
    if (foot && this._next && !this._moreError) return; // the spinner already shows
    this._render();
  }

  _render() {
    if (!this.ctx) return;
    let body;
    if (this._error)
      body = `<ha-card class="msg">Couldn't load the journal: ${esc(this._error)} <button class="link" data-act="retry">Retry</button></ha-card>`;
    else if (!this._entries) body = `<ha-card class="msg"><span class="spinner"></span></ha-card>`;
    else if (!this._entries.length)
      body = `<ha-card class="empty-card"><div class="big">No journal entries yet</div>
        <div class="msg">Notes written in the Junior app show up here, newest first.</div></ha-card>`;
    else {
      const groups = [];
      for (const e of this._entries) {
        const g = groups[groups.length - 1];
        if (g && g.date === e.date) g.items.push(e);
        else groups.push({ date: e.date, items: [e] });
      }
      body = groups
        .map(
          (g) => `<section>
            <h3><button class="link day" data-act="day" data-day="${esc(g.date)}" title="Open this day">${esc(this._dayLabel(g.date))}<span class="chev">›</span></button></h3>
            <ha-card>${g.items.map((e) => this._entry(e)).join("")}</ha-card>
          </section>`,
        )
        .join("");
      body += this._foot();
    }

    // Keep focus and caret in an open editor across the re-render.
    const active = this.shadowRoot.activeElement;
    const keep = active?.dataset?.id && active.dataset.field
      ? { id: active.dataset.id, field: active.dataset.field, s: active.selectionStart, e: active.selectionEnd }
      : null;

    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}${STYLE}</style><div class="journal">${body}</div>`;

    if (keep) {
      const el = this.shadowRoot.querySelector(`[data-id="${CSS.escape(keep.id)}"][data-field="${keep.field}"]`);
      if (el && !el.disabled) {
        el.focus();
        try {
          el.setSelectionRange(keep.s, keep.e);
        } catch {
          /* datetime inputs have no selection */
        }
      }
    }
    this._observe();
  }
}

const STYLE = `
  .journal { max-width:760px; margin:0 auto; }
  section { margin-bottom:18px; }
  h3 { margin:0 0 6px 4px; font-size:14px; font-weight:500; }
  h3 .day { color:var(--secondary-text-color); font-weight:500; display:inline-flex; align-items:center; gap:6px; text-align:left; }
  h3 .day:hover { color:var(--primary-color); }
  .chev { font-size:18px; line-height:1; opacity:.6; }
  ha-card { padding:4px 16px; }
  ha-card.msg { padding:16px; }
  .entry { display:grid; grid-template-columns:minmax(54px, max-content) 1fr auto; gap:4px 12px; align-items:start; padding:12px 0;
    border-top:1px solid var(--divider-color); }
  .entry:first-child { border-top:0; }
  .time { white-space:nowrap; min-width:74px; font-variant-numeric:tabular-nums; font-size:14px; text-align:left; display:inline-flex; align-items:center; gap:7px;
    padding-top:1px; }
  .time::before { content:""; width:8px; height:8px; border-radius:50%; background:${C.note}; flex:none; }
  .text { white-space:pre-wrap; overflow-wrap:anywhere; font-size:15px; line-height:1.45; min-width:0; }
  .actions { display:flex; gap:14px; align-items:center; font-size:13px; white-space:nowrap; opacity:.85; }
  .actions .link { font-size:13px; }
  .actions .del { color:var(--secondary-text-color); }
  .actions .del:hover { color:var(--error-color, #db4437); }
  .actions.confirm { gap:8px; opacity:1; }
  .ask { color:var(--secondary-text-color); }
  .btn.danger { color:var(--error-color, #db4437); border-color:color-mix(in srgb, var(--error-color, #db4437) 50%, transparent); }
  .btn.primary { background:var(--primary-color); color:var(--text-primary-color, white); border-color:var(--primary-color); min-width:64px; }
  .btn.primary:hover:not([disabled]) { background:var(--primary-color); filter:brightness(1.1); }
  .btn .spinner { width:12px; height:12px; vertical-align:middle; }
  .err { grid-column:1 / -1; color:var(--error-color, #db4437); font-size:13px; }
  .editing { display:flex; flex-direction:column; gap:8px; }
  textarea { width:100%; resize:vertical; line-height:1.45; font-size:15px; }
  .editrow { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .grow { flex:1; }
  input[type="datetime-local"] { color-scheme:light dark; }
  .foot { text-align:center; padding:12px; font-size:13px; color:var(--secondary-text-color); }
  .foot.err { color:var(--error-color, #db4437); }
  .empty-card { padding:32px 16px; text-align:center; }
  .empty-card .big { font-size:16px; font-weight:500; margin-bottom:6px; }
  @media (max-width: 480px) {
    ha-card { padding:2px 12px; }
    .entry { grid-template-columns:1fr auto; }
    .text { grid-column:1 / -1; grid-row:2; }
    .actions { grid-column:2; grid-row:1; }
    .actions.confirm { grid-column:1 / -1; grid-row:3; justify-content:flex-end; }
  }
`;

if (!customElements.get("junior-journal-tab")) customElements.define("junior-journal-tab", JournalTab);
