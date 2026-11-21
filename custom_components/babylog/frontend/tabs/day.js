// Day tab: one day at a glance.
//
// Right quarter: Milk, Sleep and Diapers tiles (% of a usual day over the last
// 14 days; on today also the next predicted feed and sleep). Left: the day's
// timeline from midnight, one row for sleep and one for feeds, with what was
// logged and, on today, the predictions after now (to now + 16 h); below it the
// day's log: every entry (notes, sleeps, feeds, diapers) with an add box on top,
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
    this.shadowRoot.addEventListener("change", (ev) => {
      if (ev.target.id === "pick" && ev.target.value) this.ctx.open("day", ev.target.value);
    });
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
    if (!el) return;
    const { action } = el.dataset;
    const day = parseDate(this.ctx.date);
    if (action === "prev") this.ctx.open("day", isoDate(addDays(day, -1)));
    else if (action === "next") this.ctx.open("day", isoDate(addDays(day, 1)));
    else if (action === "today") this.ctx.open("day", today());
  }

  // MARK: render

  _render() {
    const d = this._data;
    const lang = this.ctx.lang;
    const label = parseDate(this.ctx.date).toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    const isToday = this.ctx.date === today();
    const before = d?.first_day && this.ctx.date <= d.first_day;

    let body;
    if (this._error) body = `<ha-card class="msg">Couldn't load the day: ${esc(this._error)}</ha-card>`;
    else if (!d) body = `<ha-card class="msg">Loading…</ha-card>`;
    else
      body = `<div class="layout">
        <div class="side">${this._tiles(d)}</div>
        <div class="main">
          <ha-card>
            <div class="head"><h2>${d.today ? "Today and next" : "Timeline"}</h2>${legendHtml(d.today)}</div>
            ${timeline(d, lang, this._chartWidth())}
            ${d.today ? upcoming(d, lang) : ""}
          </ha-card>
          <ha-card class="journal"><div class="head"><h2>Journal</h2></div><div id="journal"></div></ha-card>
        </div>
      </div>`;

    this._drawnWidth = this._chartWidth();
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}${STYLE}</style>
      <div class="bar">
        <button class="icon" data-action="prev" title="Previous day" ${before ? "disabled" : ""}>‹</button>
        <label class="date"><span>${esc(label)}</span><input id="pick" type="date" value="${this.ctx.date}" max="${today()}" aria-label="Pick a day"></label>
        <button class="icon" data-action="next" title="Next day" ${isToday ? "disabled" : ""}>›</button>
        <button class="btn" data-action="today" ${isToday ? "disabled" : ""}>Today</button>
        ${this._loading ? `<span class="spinner"></span>` : ""}
      </div>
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
  }

  disconnectedCallback() {
    this._resize?.disconnect();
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
  const items = [["Sleep", C.sleep], ["Bottle", C.bottle], ["Breast", C.feed], ["Wet", C.wet], ["Poopy", C.poopy], ["Note", C.note], ["Photo", "#6fa8dc"]];
  if (today) items.push(["Predicted", "color-mix(in srgb, var(--secondary-text-color) 35%, transparent)"]);
  return `<div class="legend">${items.map(([n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join("")}</div>`;
}

// MARK: timeline

/**
 * Two rows, Sleep and Feeds, from local midnight: logged entries as solid bars
 * (diapers and journal entries as markers under the rows), then on today the
 * predictions: a pale window and a mark at the likely time; a predicted sleep
 * is a lighter bar from its likely start to its likely end.
 */
function timeline(d, lang, width = 760) {
  const W = width, L = W < 500 ? 44 : 56, R = 10, T = 24, rowH = 30, gap = 8, markH = 20, noteH = 26;
  const span = d.forecast ? Math.max(1440, (new Date(d.forecast.end) - new Date(d.forecast.start)) / 60000) : 1440;
  const H = T + noteH + gap + 2 * (rowH + gap) + markH;
  const x = (min) => L + (Math.min(Math.max(min, 0), span) / span) * (W - L - R);
  const origin = d.forecast ? new Date(d.forecast.start).getTime() : null;
  const m = (iso) => (new Date(iso).getTime() - origin) / 60000;
  // A notes row on top (notes with their text, photos), then sleep and feeds.
  const rows = { notes: T, sleep: T + noteH + gap, feed: T + noteH + gap + rowH + gap };
  const mk = rows.feed + rowH + gap;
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
    svg += `<rect x="${x(a)}" y="${T - 6}" width="${x(b) - x(a)}" height="${mk - T + 6}" class="nightbg"/>`;
  }
  // Hour grid.
  // Hour labels: as many as fit (about 44 px each).
  const step = [1, 2, 3, 4, 6, 8, 12].find((h) => ((W - L - R) / (span / 60)) * h >= 44) ?? 12;
  for (let h = 0; h * 60 <= span; h += 1) {
    const xx = x(h * 60);
    svg += `<line x1="${xx}" x2="${xx}" y1="${T - 6}" y2="${mk}" class="grid ${h % 24 === 0 ? "midnight" : ""}"/>`;
    if (h % step === 0) svg += `<text x="${xx}" y="${T - 10}" class="xlab">${pad(h % 24)}${h % 24 === 0 && h ? " +1" : ":00"}</text>`;
  }
  for (const [name, y] of [["Sleep", rows.sleep], ["Feeds", rows.feed]]) {
    svg += `<rect x="${L}" y="${y}" width="${W - L - R}" height="${rowH}" rx="6" class="rowbg"/>`;
    svg += `<text x="${L - 10}" y="${y + rowH / 2 + 4}" class="ylab">${name}</text>`;
  }
  svg += `<text x="${L - 10}" y="${rows.notes + noteH / 2 + 4}" class="ylab">Notes</text>`;
  // Notes: a pin and as much of the text as fits before the next one; photos: a small picture mark.
  const pins = d.day.events.filter((e) => e.kind === "comment" || e.kind === "photo").sort((a, b) => a.minute - b.minute);
  pins.forEach((e, i) => {
    const cx = x(e.minute), cy = rows.notes + noteH / 2;
    const nextX = i + 1 < pins.length ? x(pins[i + 1].minute) : W - R;
    const tip = `${clockOf(e.minute)} ${e.kind === "photo" ? `Photo${e.comment ? `: ${e.comment}` : ""}` : e.comment ?? ""}`;
    if (e.kind === "photo") {
      svg += `<g class="pin"><rect x="${cx - 8}" y="${cy - 7}" width="16" height="13" rx="3" fill="#6fa8dc"/>
        <circle cx="${cx}" cy="${cy - 0.5}" r="3.3" fill="var(--card-background-color, white)"/><title>${esc(tip)}</title></g>`;
    } else {
      svg += `<g class="pin"><circle cx="${cx}" cy="${cy}" r="7" fill="${C.note}"/><path d="M${cx - 3},${cy - 1} h6 M${cx - 3},${cy + 2} h4" class="pinline"/><title>${esc(tip)}</title></g>`;
    }
    const room = nextX - cx - 18;
    const text = e.kind === "photo" ? e.comment ?? "" : e.comment ?? "";
    if (room > 30 && text) {
      const fit = Math.floor(room / 6.6);
      const shown = text.length > fit ? `${text.slice(0, Math.max(fit - 1, 1)).trimEnd()}…` : text;
      svg += `<text x="${cx + 11}" y="${cy + 4}" class="notelab">${esc(shown.replace(/\s+/g, " "))}<title>${esc(tip)}</title></text>`;
    }
  });

  // Logged.
  for (const s of d.day.segments) {
    const sleep = s.kind === "sleep";
    const y = sleep ? rows.sleep : rows.feed;
    const end = s.active && nowMin != null ? nowMin : s.end;
    const h = sleep ? rowH - 8 : rowH - 14;
    const color = sleep ? C.sleep : C[s.type] ?? C.feed;
    const tip = `${sleep ? "Sleep" : s.type === "bottle" ? "Bottle" : "Breast"} ${clockOf(s.start)}–${s.active ? "now" : clockOf(s.end)} (${hm(end - s.start)})${s.amount_ml ? `, ${s.amount_ml} mL` : ""}`;
    svg += `<rect x="${x(s.start)}" y="${y + (rowH - h) / 2}" width="${Math.max(x(end) - x(s.start), 3)}" height="${h}" rx="${h / 2}" fill="${color}"><title>${esc(tip)}</title></rect>`;
  }
  for (const e of d.day.events) {
    const cx = x(e.minute);
    if (e.kind === "diaper") {
      const tip = `Diaper ${clockOf(e.minute)}: ${[e.wet && "wet", e.pooped && "poopy"].filter(Boolean).join(" + ")}`;
      svg += `<circle cx="${cx}" cy="${mk + 8}" r="5" fill="${e.pooped ? C.poopy : C.wet}" class="marker"><title>${esc(tip)}</title></circle>`;
    }
  }

  // Predicted (today).
  if (d.forecast) {
    const events = d.forecast.events;
    const pale = (e, y, color) => {
      const a = x(m(e.earliest)), b = x(m(e.latest));
      return `<rect x="${a}" y="${y + 3}" width="${Math.max(b - a, 4)}" height="${rowH - 6}" rx="${(rowH - 6) / 2}" fill="${color}" fill-opacity=".16" stroke="${color}" stroke-opacity=".45" stroke-dasharray="4 3"/>`;
    };
    const mark = (e, y, color, text) =>
      `<rect x="${x(m(e.likely)) - 2}" y="${y + 1}" width="4" height="${rowH - 2}" rx="2" fill="${color}"><title>${esc(`${text} ~${timeOf(e.likely, lang)} (${timeOf(e.earliest, lang)}–${timeOf(e.latest, lang)}): ${e.basis}`)}</title></rect>`;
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
          svg += `<rect x="${a}" y="${rows.sleep + 9}" width="${Math.max(b - a, 3)}" height="${rowH - 18}" rx="${(rowH - 18) / 2}" fill="${C.sleep}" fill-opacity=".55"/>`;
        }
        svg += mark(e, rows.sleep, C.night, e.kind === "morning" ? "Up for the day" : "Wakes");
        sleepStart = null;
      }
    }
    // Still asleep at the end of the range.
    if (sleepStart) {
      const a = x(m(sleepStart.likely));
      svg += `<rect x="${a}" y="${rows.sleep + 9}" width="${Math.max(x(span) - a, 3)}" height="${rowH - 18}" rx="${(rowH - 18) / 2}" fill="${C.sleep}" fill-opacity=".55"/>`;
    }
  }
  if (nowMin != null) svg += `<line x1="${x(nowMin)}" x2="${x(nowMin)}" y1="${T - 6}" y2="${mk + 14}" class="now"/>`;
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
  .bar { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:16px; }
  .bar .icon { width:34px; height:34px; border-radius:50%; border:0; background:none; color:var(--primary-text-color); font-size:24px; line-height:1; cursor:pointer; }
  .bar .icon:hover:not([disabled]) { background:var(--secondary-background-color); }
  .bar .icon[disabled] { color:var(--disabled-text-color); cursor:default; }
  .date { position:relative; font-size:16px; font-weight:500; min-width:220px; text-align:center; cursor:pointer; }
  .date input { position:absolute; inset:0; opacity:0; cursor:pointer; width:100%; }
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
  .notelab { fill:var(--primary-text-color); font-size:12px; font-weight:500; }
  .pinline { stroke:#5c4a14; stroke-width:1.4; stroke-linecap:round; }
  .pin { cursor:default; }
  .upcoming span { display:inline-flex; align-items:center; gap:6px; }
  .upcoming i { width:10px; height:10px; border-radius:3px; display:inline-block; }
  .upcoming b { color:var(--primary-text-color); font-weight:500; }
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
    .date { min-width:0; flex:1; font-size:15px; }
  }
`;

if (!customElements.get("junior-day-tab")) customElements.define("junior-day-tab", DayTab);
