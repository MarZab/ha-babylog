// Calendar tab: months, newest first, each day marked when it has a journal
// entry; a day opens its Day tab. Scrolling down loads older months
// (babylog/calendar pages) back to the month of the first logged day.

import { BASE_STYLE, C, JuniorTab, addDays, esc, isoDate, pad, parseDate } from "../common.js";

const PAGE = 6; // months per request
const MAX = 24; // the API's limit per request

class CalendarTab extends JuniorTab {
  constructor() {
    super();
    this.shadowRoot.addEventListener("click", (ev) => {
      const el = ev.target.closest("button[data-day]");
      if (el) this.ctx.open("day", el.dataset.day);
    });
  }

  disconnectedCallback() {
    this._observer?.disconnect();
  }

  connectedCallback() {
    if (this._months) this._watch();
  }

  load() {
    this._gen = (this._gen ?? 0) + 1;
    this._months = [];
    this._next = undefined; // undefined: nothing loaded yet; null: reached the first month
    this._busy = false;
    this._error = null;
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}${STYLE}</style>
      <div class="legend top">
        <span><i class="lj"></i>Journal entry</span><span><i class="lt"></i>Today</span>
      </div>
      <div class="months"></div>
      <div class="foot"></div>
      <div class="sentinel"></div>`;
    this._more();
  }

  /** The app synced: reload the months shown (journal marks may change), keeping the scroll position. */
  async refresh() {
    if (!this._months?.length) return this.load();
    const gen = ++this._gen; // drops an older-months load in flight; _watch() asks again
    this._busy = true;
    const oldest = this._months[this._months.length - 1].month;
    let months = [], before, res;
    try {
      do {
        res = await this.ctx.ws("babylog/calendar", { months: MAX, ...(before ? { before } : {}) });
        months.push(...res.months);
        before = res.next;
      } while (before && before > oldest);
    } catch {
      if (gen === this._gen) {
        this._busy = false;
        this._watch();
      }
      return; // keep what is shown; the next sync tries again
    }
    if (gen !== this._gen) return;
    this._busy = false;
    // A 24-month page may reach past the oldest month shown: keep only those shown.
    const shown = months.filter((m) => m.month >= oldest);
    this._next = shown.length < months.length ? oldest : res.next;
    this._months = shown;
    this._meta(res);
    this._render();
  }

  async _more() {
    if (this._busy || this._next === null || this._error) return;
    this._busy = true;
    const gen = this._gen;
    this._foot();
    let res;
    try {
      res = await this.ctx.ws("babylog/calendar", { months: PAGE, ...(this._next ? { before: this._next } : {}) });
    } catch (err) {
      if (gen !== this._gen) return;
      this._busy = false;
      this._error = err.message ?? String(err);
      this._foot();
      return;
    }
    if (gen !== this._gen) return;
    this._busy = false;
    this._meta(res);
    this._months.push(...res.months);
    this._next = res.next;
    this._append(res.months);
    this._watch();
  }

  _meta(res) {
    this._today = res.today ?? isoDate(new Date());
    this._first = res.first_day ?? null;
  }

  /** (Re)observe the sentinel: observing again reports it at once if it is still visible. */
  _watch() {
    this._observer?.disconnect();
    if (this._next === null || !this.isConnected) return this._foot();
    const sentinel = this.shadowRoot.querySelector(".sentinel");
    if (!sentinel) return;
    this._observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) this._more();
    }, { rootMargin: "0px 0px 600px 0px" });
    this._observer.observe(sentinel);
    this._foot();
  }

  _foot() {
    const foot = this.shadowRoot.querySelector(".foot");
    if (!foot) return;
    if (this._error) {
      foot.innerHTML = `<span class="msg">Couldn't load: ${esc(this._error)}</span> <button class="btn retry">Retry</button>`;
      foot.querySelector(".retry").onclick = () => {
        this._error = null;
        this._more();
      };
    } else if (this._busy) foot.innerHTML = `<span class="spinner"></span>`;
    else if (this._next === null)
      foot.innerHTML = this._first
        ? `<span class="msg">Logged since ${esc(this._fmt(this._first, { day: "numeric", month: "long", year: "numeric" }))}</span>`
        : `<span class="msg">Nothing logged yet</span>`;
    else foot.innerHTML = "";
  }

  _render() {
    const box = this.shadowRoot.querySelector(".months");
    if (!box) return;
    box.innerHTML = this._months.map((m) => this._month(m)).join("");
    this._watch();
  }

  _append(months) {
    this.shadowRoot.querySelector(".months")?.insertAdjacentHTML("beforeend", months.map((m) => this._month(m)).join(""));
  }

  _fmt(day, opts) {
    return parseDate(day).toLocaleDateString(this.ctx.lang, opts);
  }

  _weekdays() {
    if (this._wdLang !== this.ctx.lang) {
      const monday = new Date(2024, 0, 1); // a Monday
      this._wd = [...Array(7)].map((_, i) => addDays(monday, i).toLocaleDateString(this.ctx.lang, { weekday: "short" }));
      this._wdLang = this.ctx.lang;
    }
    return this._wd;
  }

  _month({ month, journal_days }) {
    const [y, mo] = month.split("-").map(Number);
    const journal = new Set(journal_days);
    const lead = (new Date(y, mo - 1, 1).getDay() + 6) % 7; // Monday first
    const len = new Date(y, mo, 0).getDate();
    let cells = `<span class="pad"></span>`.repeat(lead);
    for (let d = 1; d <= len; d++) {
      const day = `${month}-${pad(d)}`;
      const off = day !== this._today && (day > this._today || !this._first || day < this._first);
      const cls = ["d", off && "off", journal.has(day) && "j", day === this._today && "today"].filter(Boolean).join(" ");
      const label = this._fmt(day, { weekday: "long", day: "numeric", month: "long" }) + (journal.has(day) ? " · journal" : "");
      cells += off
        ? `<span class="${cls}">${d}</span>`
        : `<button class="${cls}" data-day="${day}" title="${esc(label)}">${d}</button>`;
    }
    const count = journal.size;
    return `<ha-card class="month" data-month="${month}">
      <div class="mhead"><h2>${esc(this._fmt(`${month}-01`, { month: "long", year: "numeric" }))}</h2>
        ${count ? `<span class="unit">${count} journal ${count === 1 ? "day" : "days"}</span>` : ""}</div>
      <div class="grid7">${this._weekdays().map((w) => `<span class="wd">${esc(w)}</span>`).join("")}${cells}</div>
    </ha-card>`;
  }
}

const STYLE = `
  .months { display:grid; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); gap:16px; }
  .legend.top { margin:0 4px 12px; }
  .legend i.lj { background:${C.note}; border-radius:50%; }
  .legend i.lt { border:2px solid var(--primary-color); border-radius:50%; box-sizing:border-box; }
  .month { padding:14px 14px 12px; }
  .mhead { display:flex; align-items:baseline; gap:8px; margin:0 2px 8px; }
  .mhead h2 { text-transform:capitalize; }
  .grid7 { display:grid; grid-template-columns:repeat(7, 1fr); gap:2px; text-align:center; }
  .wd { font-size:11px; color:var(--secondary-text-color); padding:2px 0 6px; text-transform:capitalize;
    overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .d { display:flex; align-items:center; justify-content:center; aspect-ratio:1; width:min(100%, 44px); margin:0 auto;
    border:0; border-radius:50%; background:none; font:inherit; font-size:14px; color:var(--primary-text-color);
    padding:0; box-sizing:border-box; font-variant-numeric:tabular-nums; }
  button.d { cursor:pointer; }
  button.d:hover { background:var(--secondary-background-color); }
  button.d:focus-visible { outline:2px solid var(--primary-color); outline-offset:1px; }
  .d.j { background:${C.note}; color:rgba(0,0,0,.87); font-weight:500; }
  button.d.j:hover { background:color-mix(in srgb, ${C.note} 80%, var(--primary-text-color)); }
  .d.today { box-shadow:inset 0 0 0 2px var(--primary-color); font-weight:700; color:var(--primary-color); }
  .d.j.today { color:rgba(0,0,0,.87); }
  .d.off { color:var(--disabled-text-color); opacity:.6; }
  .foot { display:flex; justify-content:center; align-items:center; gap:10px; min-height:40px; padding:12px 0; }
  .sentinel { height:1px; }
  @media (max-width: 480px) { .months { gap:10px; } .month { padding:12px 10px 10px; } }
`;

if (!customElements.get("junior-calendar-tab")) customElements.define("junior-calendar-tab", CalendarTab);
