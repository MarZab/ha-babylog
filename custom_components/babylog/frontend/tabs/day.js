// Day tab: one day at a glance.
//
// Right quarter: Milk, Sleep and Diapers tiles (% of a usual day over the last
// 14 days; on today also the next predicted feed and sleep). Left: the day's
// timeline from midnight, one row for sleep and one for feeds, with what was
// logged and, on today, the predictions after now (to now + 16 h); below it the
// day's log: every entry (notes and photos; feeds, sleeps, diapers folded) with an add box on top,
// editing and deleting (the <junior-journal> component, as on the Journal tab), to add
// one. Data: babylog/day; writes: babylog/comment/add|update|delete.

import { BASE_STYLE, C, JuniorTab, addDays, esc, hm, isoDate, pad, parseDate, tile, timeOf, today } from "../common.js";
import "../journal.js";

const SLEEP_LABEL = { nap: "Nap", bedtime: "Bedtime", back_to_sleep: "Back to sleep", night: "Night", morning: "Up for the day" };

class DayTab extends JuniorTab {
  constructor() {
    super();
    // The journal component lives across re-renders (keeps what is being typed).
    this._journalEl = document.createElement("junior-journal");
    this.shadowRoot.addEventListener("journal-changed", () => this.load());
    this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
    // Escape closes the picker wherever the focus is.
    this._onKey = (ev) => {
      if (ev.key === "Escape" && this._picker) {
        this._picker = null;
        this._render();
      }
    };
    this._picker = null; // the month shown in the date picker ("YYYY-MM-01"), or null when closed
    this._firstDay = null; // where the log starts (greys out earlier days)
  }

  async load() {
    const token = (this._token = Symbol());
    this._loading = true;
    if (this._data?.date !== this.ctx.date) this._data = null;
    this._render();
    try {
      const data = await this.ctx.ws("babylog/day", { date: this.ctx.date });
      if (token !== this._token) return;
      this._data = data;
      this._error = null;
    } catch (err) {
      if (token !== this._token) return;
      this._error = err.message ?? String(err);
    }
    this._loading = false;
    this._render();
  }

  // MARK: actions

  _onClick(ev) {
    const el = ev.target.closest("[data-action]");
    // A click outside the open picker closes it.
    if (this._picker && !ev.target.closest(".picker, [data-action=picker]")) {
      this._picker = null;
      this._render();
    }
    if (!el || el.disabled) return;
    const { action, date } = el.dataset;
    const day = parseDate(this.ctx.date);
    const go = (iso) => {
      this._picker = null;
      this.ctx.open("day", iso);
    };
    if (action === "prev") go(isoDate(addDays(day, -1)));
    else if (action === "next") go(isoDate(addDays(day, 1)));
    else if (action === "today") go(today());
    else if (action === "go") go(date);
    else if (action === "picker") {
      this._picker = this._picker ? null : `${this.ctx.date.slice(0, 7)}-01`;
      this._render();
    } else if (action === "month") {
      const m = parseDate(this._picker);
      this._picker = isoDate(new Date(m.getFullYear(), m.getMonth() + Number(el.dataset.step), 1));
      this._render();
    }
  }

  /** Can this day be opened (between the first logged day and today)? */
  _open(iso) {
    return iso <= today() && (!this._firstDay || iso >= this._firstDay);
  }

  /** The date button, previous / next, the week around the day, Today; and the picker when open. */
  _dayBar() {
    const lang = this.ctx.lang;
    const sel = this.ctx.date;
    const day = parseDate(sel);
    const now = today();
    const weekday = day.toLocaleDateString(lang, { weekday: "long" });
    const month = day.toLocaleDateString(lang, { month: "long", year: "numeric" });
    const rel = sel === now ? "Today" : sel === isoDate(addDays(parseDate(now), -1)) ? "Yesterday" : "";
    const monday = addDays(day, -((day.getDay() + 6) % 7));
    const week = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(monday, i), iso = isoDate(d);
      const cls = `wd${iso === sel ? " on" : ""}${iso === now ? " now" : ""}`;
      return `<button class="${cls}" data-action="go" data-date="${iso}" ${this._open(iso) ? "" : "disabled"} title="${esc(d.toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" }))}">
        <small>${esc(d.toLocaleDateString(lang, { weekday: "narrow" }))}</small><b>${d.getDate()}</b></button>`;
    }).join("");
    return `<div class="daybar">
      <button class="icon" data-action="prev" title="Previous day" ${this._open(isoDate(addDays(day, -1))) ? "" : "disabled"}>‹</button>
      <button class="datebtn${this._picker ? " open" : ""}" data-action="picker" aria-haspopup="dialog" aria-expanded="${!!this._picker}" title="Pick a day">
        <span class="big">${day.getDate()}</span>
        <span class="dtext"><b>${esc(rel ? `${rel} · ${weekday}` : weekday)}</b><small>${esc(month)}</small></span>
        <span class="caret">▾</span>
      </button>
      <button class="icon" data-action="next" title="Next day" ${sel < now ? "" : "disabled"}>›</button>
      <div class="week">${week}</div>
      <span class="grow"></span>
      ${this._loading ? `<span class="spinner"></span>` : ""}
      <button class="btn" data-action="today" ${sel === now ? "disabled" : ""}>Today</button>
      ${this._picker ? this._pickerHtml() : ""}
    </div>`;
  }

  _pickerHtml() {
    const lang = this.ctx.lang;
    const m = parseDate(this._picker);
    const first = new Date(m.getFullYear(), m.getMonth(), 1);
    const days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
    const lead = (first.getDay() + 6) % 7; // Monday first
    const now = today();
    const prevMonth = isoDate(new Date(m.getFullYear(), m.getMonth(), 0));
    const nextMonth = isoDate(new Date(m.getFullYear(), m.getMonth() + 1, 1));
    const names = Array.from({ length: 7 }, (_, i) =>
      `<span class="wn">${esc(addDays(new Date(2024, 0, 1), i).toLocaleDateString(lang, { weekday: "narrow" }))}</span>`,
    ).join("");
    let cells = "<span></span>".repeat(lead);
    for (let n = 1; n <= days; n++) {
      const iso = isoDate(new Date(m.getFullYear(), m.getMonth(), n));
      const cls = `pd${iso === this.ctx.date ? " on" : ""}${iso === now ? " now" : ""}`;
      cells += `<button class="${cls}" data-action="go" data-date="${iso}" ${this._open(iso) ? "" : "disabled"}>${n}</button>`;
    }
    return `<div class="picker" role="dialog" aria-label="Pick a day">
      <div class="phead">
        <button class="icon" data-action="month" data-step="-1" ${this._firstDay && prevMonth < this._firstDay ? "disabled" : ""} title="Previous month">‹</button>
        <b>${esc(m.toLocaleDateString(lang, { month: "long", year: "numeric" }))}</b>
        <button class="icon" data-action="month" data-step="1" ${nextMonth > now ? "disabled" : ""} title="Next month">›</button>
      </div>
      <div class="pgrid">${names}${cells}</div>
      <div class="pfoot"><button class="link" data-action="today">Today</button></div>
    </div>`;
  }

  // MARK: render

  _render() {
    const d = this._data;
    const lang = this.ctx.lang;
    if (d?.first_day) this._firstDay = d.first_day;

    let body;
    if (this._error) body = `<ha-card class="msg">Couldn't load the day: ${esc(this._error)}</ha-card>`;
    else if (!d) body = `<ha-card class="msg">Loading…</ha-card>`;
    else
      body = `<div class="layout">
        <div class="side">${this._tiles(d)}</div>
        <div class="main">
          <ha-card>
            <div class="head"><h2>${d.today ? "Today" : "Timeline"}</h2>${legendHtml(d.today)}</div>
            ${timeline(d, lang, this._chartWidth())}
            ${d.today ? upcoming(d, lang) : ""}
          </ha-card>
          <ha-card class="journal"><div class="head"><h2>Journal</h2></div><div id="journal"></div></ha-card>
        </div>
      </div>`;

    this._drawnWidth = this._chartWidth();
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}${STYLE}</style>
      ${this._dayBar()}
      ${body}`;
    const slot = this.shadowRoot.getElementById("journal");
    if (slot && d) {
      const j = this._journalEl;
      j.ctx = this.ctx;
      j.options = {
        day: d.date, add: true, groups: false, link: false, fold: ["comment", "photo"],
        empty: "Nothing logged on this day yet.", emptyFolded: "No notes or photos on this day yet.",
      };
      j.entries = d.entries;
      slot.replaceWith(j);
    }
  }

  /** The timeline's drawing width: about its on-screen width, so text stays readable. */
  _chartWidth() {
    const host = this.getBoundingClientRect().width || 1000;
    const main = host > 870 ? host * 0.75 - 16 : host; // the left 3/4 next to the tiles, or full width
    return Math.round(Math.min(Math.max(main - 34, 320), 1000));
  }

  connectedCallback() {
    this._resize ??= new ResizeObserver(() => {
      const w = this._chartWidth();
      if (this._data && Math.abs(w - (this._drawnWidth ?? w)) > 40) this._render();
    });
    this._resize.observe(this);
    window.addEventListener("keydown", this._onKey);
  }

  disconnectedCallback() {
    this._resize?.disconnect();
    window.removeEventListener("keydown", this._onKey);
  }

  _tiles(d) {
    const s = d.summary, day = d.day, lang = this.ctx.lang;
    // The next events from the forecast: like the prediction, but never before now.
    const events = d.forecast?.events ?? [];
    const nextFeed = events.find((e) => e.type === "feed");
    const nextSleep = events.find((e) => e.type !== "feed");
    const at = (e) => (e ? `~${timeOf(e.likely, lang)}` : "–");
    const next = (text) => (d.today ? `<div class="next">${text}</div>` : "");
    const sleepNext = !nextSleep
      ? "Next sleep –"
      : nextSleep.type === "wake"
        ? `${nextSleep.kind === "morning" ? "Up for the day" : "Wakes"} ${at(nextSleep)}`
        : `${SLEEP_LABEL[nextSleep.kind] ?? "Sleep"} ${at(nextSleep)}`;
    const feeds = `${s.feeds} feed${s.feeds === 1 ? "" : "s"}${s.bottles ? ` · ${s.bottles} bottle${s.bottles === 1 ? "" : "s"}` : ""}`;
    return `
      <div class="tilewrap">${tile("Milk", `${s.milk_ml} mL`, feeds, C.bottle, s.milk_pct)}${next(`Next feed ${at(nextFeed)}`)}</div>
      <div class="tilewrap">${tile("Sleep", hm(day.sleep_min), `night ${hm(day.night_sleep_min)} · naps ${hm(day.day_sleep_min)}`, C.sleep, s.sleep_pct)}${next(sleepNext)}</div>
      <div class="tilewrap">${tile("Diapers", `${day.diapers}`, `${day.wet} wet · ${day.poopy} poopy`, C.wet)}</div>`;
  }

}

function legendHtml(today) {
  const items = [["Sleep", C.sleep], ["Feed (breast: L / R / B)", C.bottle], ["Wet", C.wet], ["Poopy", C.poopy]];
  if (today) items.push(["Predicted", "color-mix(in srgb, var(--secondary-text-color) 35%, transparent)"]);
  return `<div class="legend">${items.map(([n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join("")}</div>`;
}

// MARK: timeline

/**
 * Two rows, Sleep and Feeds, from local midnight: logged entries as solid bars
 * (diapers as circles above the rows, hours below), then on today the
 * predictions: a pale window and a mark at the likely time; a predicted sleep
 * is a lighter bar from its likely start to its likely end.
 */
function timeline(d, lang, width = 760) {
  // Top to bottom: diaper circles, sleep, feeds, the hour labels.
  const W = width, L = W < 500 ? 44 : 56, R = 10, rowH = 30, gap = 8;
  const top = 2, dcy = top + 8, T = top + 20;
  const span = d.forecast ? Math.max(1440, (new Date(d.forecast.end) - new Date(d.forecast.start)) / 60000) : 1440;
  const x = (min) => L + (Math.min(Math.max(min, 0), span) / span) * (W - L - R);
  const origin = d.forecast ? new Date(d.forecast.start).getTime() : null;
  const m = (iso) => (new Date(iso).getTime() - origin) / 60000;
  // Sleep and feeds (notes and photos are in the log below).
  const rows = { sleep: T, feed: T + rowH + gap };
  const end = rows.feed + rowH;
  const H = end + 22;
  const nowMin = d.today ? (origin != null ? m(d.now) : null) : null;
  let svg = "";

  // Night shading (learned bedtime / morning wake on today, else 19:00–07:00).
  const toMin = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
  const night = d.prediction?.bedtime && d.prediction?.morning_wake
    ? [toMin(d.prediction.bedtime), toMin(d.prediction.morning_wake)]
    : [toMin(d.night.start), toMin(d.night.end)];
  for (let day = -1; day * 1440 < span; day++) {
    const a = day * 1440 + night[0], b = (day + 1) * 1440 + night[1];
    if (b <= 0 || a >= span) continue;
    svg += `<rect x="${x(a)}" y="${top}" width="${x(b) - x(a)}" height="${end - top}" class="nightbg"/>`;
  }
  // Hour grid.
  // Hour labels: as many as fit (about 44 px each).
  const step = [1, 2, 3, 4, 6, 8, 12].find((h) => ((W - L - R) / (span / 60)) * h >= 44) ?? 12;
  for (let h = 0; h * 60 <= span; h += 1) {
    const xx = x(h * 60);
    svg += `<line x1="${xx}" x2="${xx}" y1="${top}" y2="${end + 3}" class="grid ${h % 24 === 0 ? "midnight" : ""}"/>`;
    if (h % step === 0) svg += `<text x="${xx}" y="${end + 17}" class="xlab">${pad(h % 24)}${h % 24 === 0 && h ? " +1" : ":00"}</text>`;
  }
  for (const [name, y] of [["Sleep", rows.sleep], ["Feeds", rows.feed]]) {
    svg += `<rect x="${L}" y="${y}" width="${W - L - R}" height="${rowH}" rx="1" class="rowbg"/>`;
    svg += `<text x="${L - 10}" y="${y + rowH / 2 + 4}" class="ylab">${name}</text>`;
  }

  // Logged. Feeds as thick as sleeps, all in the bottle colour; a breast feed
  // carries its side (L, R, B). Diapers as circles under the rows.
  const SIDE = { left: "L", right: "R", breast: "B" };
  const h = rowH - 8;
  for (const s of d.day.segments) {
    const sleep = s.kind === "sleep";
    const y = (sleep ? rows.sleep : rows.feed) + (rowH - h) / 2;
    const end = s.active && nowMin != null ? nowMin : s.end;
    const letter = sleep ? null : SIDE[s.type];
    const w = Math.max(x(end) - x(s.start), letter ? 12 : 3);
    const tip = `${sleep ? "Sleep" : s.type === "bottle" ? "Bottle" : "Breast"} ${clockOf(s.start)}–${s.active ? "now" : clockOf(s.end)} (${hm(end - s.start)})${s.amount_ml ? `, ${s.amount_ml} mL` : ""}`;
    svg += `<g><title>${esc(tip)}</title><rect x="${x(s.start)}" y="${y}" width="${w}" height="${h}" rx="1" fill="${sleep ? C.sleep : C.bottle}"/>${
      letter ? `<text x="${x(s.start) + 6}" y="${y + h / 2 + 4}" class="sideletter">${letter}</text>` : ""
    }</g>`;
  }
  for (const e of d.day.events) {
    if (e.kind !== "diaper") continue;
    const cx = x(e.minute), cy = dcy, r = 5;
    const tip = `Diaper ${clockOf(e.minute)}: ${[e.wet && "wet", e.pooped && "poopy"].filter(Boolean).join(" + ") || "dry"}`;
    const dot = e.wet && e.pooped
      ? `<path d="M${cx},${cy - r} A${r},${r} 0 0 0 ${cx},${cy + r} Z" fill="${C.wet}"/><path d="M${cx},${cy - r} A${r},${r} 0 0 1 ${cx},${cy + r} Z" fill="${C.poopy}"/>`
      : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${e.pooped ? C.poopy : e.wet ? C.wet : "var(--secondary-text-color)"}"/>`;
    svg += `<g><title>${esc(tip)}</title>${dot}</g>`;
  }

  // Predicted (today).
  if (d.forecast) {
    const events = d.forecast.events;
    const pale = (e, y, color) => {
      const a = x(m(e.earliest)), b = x(m(e.latest));
      return `<rect x="${a}" y="${y + 3}" width="${Math.max(b - a, 4)}" height="${rowH - 6}" rx="1" fill="${color}" fill-opacity=".16" stroke="${color}" stroke-opacity=".45" stroke-dasharray="4 3"/>`;
    };
    const mark = (e, y, color, text) =>
      `<rect x="${x(m(e.likely)) - 2}" y="${y + 1}" width="4" height="${rowH - 2}" rx="1" fill="${color}"><title>${esc(`${text} ~${timeOf(e.likely, lang)} (${timeOf(e.earliest, lang)}–${timeOf(e.latest, lang)}): ${e.basis}`)}</title></rect>`;
    // Only the next feed and the next sleep change get their window; later
    // predictions (each built on the one before) are just their likely times.
    let sleepStart = d.forecast.asleep ? { likely: d.now } : null;
    let feedWindow = true, sleepWindow = true;
    for (const e of events) {
      if (e.type === "feed") {
        if (feedWindow) svg += pale(e, rows.feed, C.bottle);
        svg += mark(e, rows.feed, C.bottle, "Feed");
        feedWindow = false;
      } else if (e.type === "sleep") {
        if (sleepWindow) svg += pale(e, rows.sleep, C.sleep);
        svg += mark(e, rows.sleep, C.sleep, SLEEP_LABEL[e.kind] ?? "Sleep");
        sleepWindow = false;
        sleepStart = e;
      } else if (e.type === "wake") {
        if (sleepWindow) svg += pale(e, rows.sleep, C.sleep);
        sleepWindow = false;
        if (sleepStart) {
          const a = x(m(sleepStart.likely)), b = x(m(e.likely));
          svg += `<rect x="${a}" y="${rows.sleep + 9}" width="${Math.max(b - a, 3)}" height="${rowH - 18}" rx="1" fill="${C.sleep}" fill-opacity=".55"/>`;
        }
        svg += mark(e, rows.sleep, C.night, e.kind === "morning" ? "Up for the day" : "Wakes");
        sleepStart = null;
      }
    }
    // Still asleep at the end of the range.
    if (sleepStart) {
      const a = x(m(sleepStart.likely));
      svg += `<rect x="${a}" y="${rows.sleep + 9}" width="${Math.max(x(span) - a, 3)}" height="${rowH - 18}" rx="1" fill="${C.sleep}" fill-opacity=".55"/>`;
    }
  }
  if (nowMin != null) svg += `<line x1="${x(nowMin)}" x2="${x(nowMin)}" y1="${top}" y2="${end + 3}" class="now"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" style="aspect-ratio:${W}/${H}">${svg}</svg>`;
}

const clockOf = (min) => `${pad(Math.floor(min / 60) % 24)}:${pad(Math.floor(min % 60))}`;

/** The next predicted events as text: "Feed ~13:45 · Nap ~13:10–14:18 · Bedtime ~18:20". */
function upcoming(d, lang) {
  const out = [];
  let sleep = null;
  for (const e of d.forecast.events) {
    if (out.length >= 6) break;
    const t = timeOf(e.likely, lang);
    if (e.type === "feed") out.push(["Feed", `~${t}`, C.bottle]);
    else if (e.type === "sleep") sleep = [SLEEP_LABEL[e.kind] ?? "Sleep", t];
    else if (e.type === "wake") {
      if (sleep) out.push([sleep[0], `~${sleep[1]}–${t}`, C.sleep]);
      else out.push([e.kind === "morning" ? "Up for the day" : "Wakes", `~${t}`, C.night]);
      sleep = null;
    }
  }
  if (sleep) out.push([sleep[0], `~${sleep[1]}`, C.sleep]);
  if (!out.length) return `<div class="empty upcoming">Not enough recent data to predict yet.</div>`;
  return `<div class="upcoming">${out.map(([a, b, c]) => `<span><i style="background:${c}"></i>${esc(a)} <b>${esc(b)}</b></span>`).join("")}</div>`;
}

const STYLE = `
  .daybar { position:relative; display:flex; align-items:center; gap:6px; margin-bottom:16px; padding:6px 8px;
    background:var(--card-background-color); border:1px solid var(--divider-color); border-radius:var(--ha-card-border-radius, 12px); }
  .icon { width:36px; height:36px; border-radius:50%; border:0; background:none; color:var(--primary-text-color); font-size:24px; line-height:1;
    cursor:pointer; flex:none; }
  .icon:hover:not([disabled]) { background:var(--secondary-background-color); }
  .icon[disabled] { color:var(--disabled-text-color); cursor:default; }
  /* A fixed width, so the week strip next to it doesn't move from day to day. */
  .datebtn { display:flex; align-items:center; gap:10px; border:0; background:none; color:inherit; font:inherit; cursor:pointer;
    padding:4px 10px 4px 4px; border-radius:12px; text-align:left; width:262px; flex:none; box-sizing:border-box; }
  .dtext { flex:1; }
  .datebtn:hover, .datebtn.open { background:var(--secondary-background-color); }
  .datebtn .big { width:44px; height:44px; flex:none; border-radius:12px; display:flex; align-items:center; justify-content:center;
    font-size:21px; font-weight:600; background:var(--primary-color); color:var(--text-primary-color, white); }
  .dtext { display:flex; flex-direction:column; line-height:1.25; min-width:0; }
  .dtext b { font-size:15px; font-weight:500; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .dtext small { font-size:12px; color:var(--secondary-text-color); }
  .caret { color:var(--secondary-text-color); font-size:12px; transition:transform .15s; }
  .datebtn.open .caret { transform:rotate(180deg); }
  .week { display:flex; gap:4px; margin-left:10px; padding-left:12px; border-left:1px solid var(--divider-color); }
  .wd, .pd { border:0; background:none; color:var(--primary-text-color); font:inherit; cursor:pointer; border-radius:10px; }
  .wd { width:38px; padding:4px 0; display:flex; flex-direction:column; align-items:center; gap:1px; }
  .wd small { font-size:11px; color:var(--secondary-text-color); text-transform:uppercase; }
  .wd b { font-size:15px; font-weight:500; }
  .wd:hover:not([disabled]), .pd:hover:not([disabled]) { background:var(--secondary-background-color); }
  .wd.on, .pd.on { background:var(--primary-color); color:var(--text-primary-color, white); }
  .wd.on small { color:inherit; opacity:.85; }
  .wd.now:not(.on), .pd.now:not(.on) { box-shadow:inset 0 0 0 1.5px var(--primary-color); }
  .wd[disabled], .pd[disabled] { color:var(--disabled-text-color); cursor:default; }
  .wd[disabled] small { color:inherit; }
  .grow { flex:1; }
  .picker { position:absolute; top:calc(100% + 6px); left:44px; z-index:5; width:296px; padding:10px 12px 8px;
    background:var(--card-background-color); border:1px solid var(--divider-color); border-radius:14px;
    box-shadow:0 8px 28px rgba(0,0,0,.18); }
  .phead { display:flex; align-items:center; justify-content:space-between; margin-bottom:6px; }
  .phead b { font-size:15px; font-weight:500; }
  .pgrid { display:grid; grid-template-columns:repeat(7, 1fr); gap:2px; text-align:center; }
  .wn { font-size:11px; color:var(--secondary-text-color); padding:4px 0; text-transform:uppercase; }
  .pd { height:36px; font-size:14px; }
  .pfoot { display:flex; justify-content:flex-end; padding-top:6px; font-size:14px; }
  .layout { display:grid; grid-template-columns:minmax(0,3fr) minmax(0,1fr); gap:16px; align-items:start; }
  .main { display:flex; flex-direction:column; gap:16px; min-width:0; }
  .side { display:flex; flex-direction:column; gap:16px; order:2; }
  .main { order:1; }
  .tilewrap ha-card { border-bottom-left-radius:0; border-bottom-right-radius:0; }
  .tilewrap .next { background:var(--card-background-color); border:1px solid var(--divider-color); border-top:0;
    border-radius:0 0 var(--ha-card-border-radius,12px) var(--ha-card-border-radius,12px); padding:8px 16px; font-size:13px; color:var(--secondary-text-color); }
  .tilewrap:not(:has(.next)) ha-card { border-radius:var(--ha-card-border-radius,12px); }
  line.midnight { stroke:var(--secondary-text-color); stroke-dasharray:3 3; }
  .upcoming { display:flex; flex-wrap:wrap; gap:6px 16px; margin-top:10px; font-size:13px; color:var(--secondary-text-color); }
  .sideletter { font-size:10px; font-weight:700; fill:#fff; text-anchor:middle; pointer-events:none; }
  .upcoming span { display:inline-flex; align-items:center; gap:6px; }
  .upcoming i { width:10px; height:10px; border-radius:3px; display:inline-block; }
  .upcoming b { color:var(--primary-text-color); font-weight:500; }
  @media (max-width: 1100px) { .week { margin-left:4px; padding-left:8px; } .wd { width:32px; } }
  @media (max-width: 870px) {
    .layout { grid-template-columns:1fr; }
    .side { order:0; display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:10px; }
    .side .tvalue { font-size:20px; }
    .side .tile { padding:10px 12px; }
    .side .tlabel .pct { display:none; }
  }
  @media (max-width: 480px) {
    .side { grid-template-columns:1fr 1fr; }
    .side .tilewrap:last-child { grid-column:1 / -1; }
    .daybar { padding:4px; gap:2px; }
    .week, .daybar .grow { display:none; }
    .datebtn { flex:1; width:auto; min-width:0; gap:8px; }
    .datebtn .big { width:40px; height:40px; font-size:19px; }
    .dtext b { font-size:14px; }
    .picker { left:8px; right:8px; width:auto; }
  }
`;

if (!customElements.get("junior-day-tab")) customElements.define("junior-day-tab", DayTab);
