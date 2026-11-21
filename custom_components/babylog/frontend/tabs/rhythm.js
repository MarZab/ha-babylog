// Rhythm tab: one row per day, newest first, in weeks. Each row is a 24 h strip
// in lanes (feeds on top; sleep, night sleep darker than naps; diaper ticks
// below) with the day's totals, milk and sleep as bars against a usual day
// (the 14 days before), and the day's journal. Scrolling down loads older days (`babylog/days` pages) until
// the start of the log; clicking a row opens that day's Day tab.
//
// The strips use percentage coordinates (not a scaled viewBox) so they keep a
// fixed height on any width and markers stay round.

import { BASE_STYLE, C, FEED_LABEL, JuniorTab, addDays, clock, esc, hm, isoDate, legend, nowMinutes, pad, parseDate, today } from "../common.js";

const PAGE = 14;
const pct = (min) => `${((Math.min(Math.max(min, 0), 1440) / 1440) * 100).toFixed(3)}%`;
const width = (a, b) => `${(((Math.min(b, 1440) - Math.max(a, 0)) / 1440) * 100).toFixed(3)}%`;
const hmm = (min) => {
  const m = Math.round(min ?? 0);
  return `${Math.floor(m / 60)}:${pad(m % 60)}`;
};
const toMin = (t) => {
  const [a, b] = t.split(":").map(Number);
  return a * 60 + b;
};
// Now, in Home Assistant's time zone.
const nowMin = nowMinutes;

// Strip lanes (px from the top of a 50 px strip).
const LANE = { feed: [2, 12], sleep: [17, 37], diaper: [41, 49] };
const USUAL_DAYS = 14;

/** ISO week number of a date. */
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
}

class RhythmTab extends JuniorTab {
  constructor() {
    super();
    this.shadowRoot.addEventListener("click", (ev) => {
      const row = ev.target.closest(".row[data-date]");
      if (row) this.ctx.open("day", row.dataset.date);
    });
    this.shadowRoot.addEventListener("keydown", (ev) => {
      const row = ev.target.closest?.(".row[data-date]");
      if (row && (ev.key === "Enter" || ev.key === " ")) {
        ev.preventDefault();
        this.ctx.open("day", row.dataset.date);
      }
    });
  }

  connectedCallback() {
    // Keep the "now" line moving while the tab is shown.
    this._tick = setInterval(() => this._moveNow(), 60_000);
  }

  disconnectedCallback() {
    clearInterval(this._tick);
    this._observer?.disconnect();
    this._observer = null;
  }

  // MARK: data

  async load() {
    const token = (this._token = {});
    this._days = new Map(); // date -> day, all loaded pages
    this._next = undefined; // cursor for older days; null at the start of the log
    this._loading = false;
    this._error = null;
    this._skeleton("Loading…");
    try {
      const page = await this.ctx.ws("babylog/days", { limit: PAGE });
      if (token !== this._token) return;
      this._apply(page, true);
    } catch (err) {
      if (token !== this._token) return;
      this._skeleton(`Couldn't load: ${esc(err.message ?? err)}`);
      return;
    }
    this._renderAll();
  }

  /** The app synced: reload the newest page, keep older pages and the scroll. */
  async refresh() {
    if (!this._days?.size) return this.load();
    const token = this._token;
    try {
      const page = await this.ctx.ws("babylog/days", { limit: PAGE });
      if (token !== this._token) return;
      const before = new Set(this._days.keys());
      this._apply(page, false);
      for (const d of page.days) this._putRow(d, !before.has(d.date));
      this._moveNow();
    } catch (err) {
      // Keep what is shown; the next sync tries again.
    }
  }

  async _more() {
    if (this._loading || !this._next) return;
    const token = this._token;
    this._loading = true;
    this._footer();
    try {
      const page = await this.ctx.ws("babylog/days", { limit: PAGE, before: this._next });
      if (token !== this._token) return;
      this._apply(page, true);
      const list = this.shadowRoot.getElementById("rows");
      list?.insertAdjacentHTML("beforeend", page.days.map((d) => this._row(d)).join(""));
      this._error = null;
    } catch (err) {
      if (token !== this._token) return;
      this._error = err.message ?? String(err);
    } finally {
      if (token === this._token) {
        this._loading = false;
        this._footer();
        this._watch();
      }
    }
  }

  /** Merge a page; `older` pages move the cursor, a refreshed first page only shortens it. */
  _apply(page, older) {
    this._night = page.night ?? this._night ?? { start: "19:00", end: "07:00" };
    this._firstDay = page.first_day ?? null;
    for (const d of page.days) this._days.set(d.date, d);
    if (older || this._next === undefined) this._next = page.next;
    else if (this._next && page.next && page.next < this._next) this._next = page.next;
  }

  // MARK: render

  _skeleton(msg) {
    this._observer?.disconnect();
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}${STYLE}</style><ha-card class="msg">${msg}</ha-card>`;
  }

  _renderAll() {
    const days = [...this._days.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
    if (!days.length) return this._skeleton("Nothing logged yet: sync from the Junior app first.");
    const hours = [0, 3, 6, 9, 12, 15, 18, 21, 24]
      .map((h) => `<span style="left:${pct(h * 60)}" class="${h === 0 ? "first" : h === 24 ? "last" : ""}">${pad(h % 24)}</span>`)
      .join("");
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}${STYLE}</style>
      <ha-card class="card">
        <div class="top">
          ${legend([
            ["Night sleep", C.night],
            ["Nap", C.sleep],
            ["Bottle", C.bottle],
            ["Breast", C.breast],
            ["Wet", C.wet],
            ["Poopy", C.poopy],
          ])}
        </div>
        <div class="axis grid-row">
          <div class="date"></div>
          <div class="hours">${hours}</div>
          <div class="tot head-tot">
            <span title="Milk, against a usual day (the 14 days before)">Milk</span><span title="Sleep, against a usual day (the 14 days before)">Sleep</span><span title="Feeds">Feeds</span><span title="Wet diapers">Wet</span><span title="Poopy diapers">Poopy</span>
          </div>
          <div class="notes head-notes">Journal</div>
        </div>
        <div id="rows">${days.map((d) => this._row(d)).join("")}</div>
        <div id="foot" class="foot"></div>
        <div id="sentinel"></div>
      </ha-card>`;
    this._footer();
    this._watch();
  }

  /** Replace a day's row in place, or put a new (newer) day at the top. */
  _putRow(d, isNew) {
    const list = this.shadowRoot.getElementById("rows");
    if (!list) return;
    const old = list.querySelector(`.row[data-date="${d.date}"]`);
    const tpl = document.createElement("template");
    tpl.innerHTML = this._row(d);
    const el = tpl.content.firstElementChild;
    if (old) old.replaceWith(el);
    else if (isNew) {
      const after = [...list.children].find((r) => r.dataset.date < d.date);
      list.insertBefore(el, after ?? null);
    }
  }

  _label(date) {
    const now = today();
    const yesterday = isoDate(addDays(parseDate(now), -1));
    const lang = this.ctx.lang;
    const day = parseDate(date);
    const main =
      date === now ? "Today" : date === yesterday ? "Yesterday" : day.toLocaleDateString(lang, { weekday: "short" });
    const opts = { day: "numeric", month: "short" };
    if (day.getFullYear() !== parseDate(now).getFullYear()) opts.year = "numeric";
    return { main, sub: day.toLocaleDateString(lang, opts) };
  }

  /** The average over the (up to) 14 logged days before `date` that are loaded, or null. */
  _usual(date, key) {
    const before = [...this._days.values()]
      .filter((x) => x.date < date && (x.feeds || x.sleep_min || x.diapers))
      .sort((a, b) => (a.date < b.date ? 1 : -1))
      .slice(0, USUAL_DAYS);
    return before.length >= 3 ? before.reduce((t, x) => t + (x[key] ?? 0), 0) / before.length : null;
  }

  /** A total with a small bar against the usual day (marked at 2/3 of the track). */
  _bar(value, usual, text, color, title) {
    const fill = usual ? Math.min(value / usual / 1.5, 1) : 0;
    const pctText = usual ? ` · ${Math.round((100 * value) / usual)}% of usual` : "";
    return `<span class="barcell" title="${esc(title + pctText)}">
      ${usual ? `<span class="track"><span class="fill" style="width:${(fill * 100).toFixed(1)}%;background:${color}"></span><span class="usual"></span></span>` : ""}
      <span class="val">${text}</span></span>`;
  }

  _row(d) {
    const isToday = d.date === today();
    const { main, sub } = this._label(d.date);
    const day = parseDate(d.date);
    const ns = toMin(this._night.start), ne = toMin(this._night.end);
    const lane = ([a, b]) => `y="${a}" height="${b - a}"`;
    let svg = `<rect x="0" y="0" width="${pct(ne)}" height="100%" class="nightbg"/>`;
    svg += `<rect x="${pct(ns)}" y="0" width="${width(ns, 1440)}" height="100%" class="nightbg"/>`;
    svg += `<rect x="0" ${lane(LANE.sleep)} width="100%" rx="1" class="lanebg"/>`;
    for (let h = 3; h < 24; h += 3) svg += `<line x1="${pct(h * 60)}" x2="${pct(h * 60)}" y1="0" y2="100%" class="tick${h % 6 ? "" : " major"}"/>`;
    for (const sg of d.segments ?? []) {
      const tip = `${sg.kind === "sleep" ? "Sleep" : FEED_LABEL[sg.type] ?? "Feed"} ${clock(sg.start)}–${sg.active ? "now" : clock(sg.end)} (${hm(sg.end - sg.start)})${sg.amount_ml ? `, ${sg.amount_ml} mL` : ""}`;
      const end = sg.active && isToday ? Math.max(nowMin(), sg.start) : sg.end;
      if (sg.kind === "sleep") {
        // Night parts (before the night's end, after its start) darker than naps.
        const parts = [];
        const cuts = [sg.start, ...[ne, ns].filter((m) => m > sg.start && m < end).sort((a, b) => a - b), end];
        for (let i = 0; i < cuts.length - 1; i++) {
          const mid = (cuts[i] + cuts[i + 1]) / 2;
          parts.push([cuts[i], cuts[i + 1], mid < ne || mid >= ns]);
        }
        svg += `<g class="${sg.active ? "active" : ""}"><title>${esc(tip)}</title>${parts
          .map(([a, b, night]) => `<rect x="${pct(a)}" ${lane(LANE.sleep)} width="${width(a, b)}" fill="${night ? C.night : C.sleep}"/>`)
          .join("")}</g>`;
      } else {
        const color = sg.type === "bottle" ? C.bottle : C.breast;
        svg += `<svg x="${pct(sg.start)}" ${lane(LANE.feed)} width="${width(sg.start, end)}" overflow="visible">
          <rect width="100%" height="100%" rx="1" fill="${color}"/><rect width="3" height="100%" rx="1" fill="${color}"/><title>${esc(tip)}</title></svg>`;
      }
    }
    for (const e of d.events ?? []) {
      if (e.kind !== "diaper") continue;
      const tip = `Diaper ${clock(e.minute)}: ${[e.wet && "wet", e.pooped && "poopy"].filter(Boolean).join(" + ") || "dry"}`;
      const [a, b] = LANE.diaper;
      svg += e.pooped
        ? `<svg x="${pct(e.minute)}" y="${(a + b) / 2}" width="1" height="1" overflow="visible"><circle r="3.6" fill="${C.poopy}"/><title>${esc(tip)}</title></svg>`
        : `<svg x="${pct(e.minute)}" y="${a}" width="1" height="1" overflow="visible"><rect x="-1.25" width="2.5" height="${b - a}" rx="0.5" fill="${C.wet}"/><title>${esc(tip)}</title></svg>`;
    }
    if (isToday) {
      const x = pct(nowMin());
      svg += `<rect x="${x}" y="0" width="${width(nowMin(), 1440)}" height="100%" class="future"/>`;
      svg += `<line x1="${x}" x2="${x}" y1="0" y2="100%" class="now"/>`;
    }
    const n = (v) => (v ? v : `<span class="zero">0</span>`);
    const photos = (d.events ?? []).filter((e) => e.kind === "photo").length;
    const notes = (d.events ?? []).filter((e) => e.kind === "comment" && e.comment).sort((a, b) => a.minute - b.minute);
    const notesText = notes.map((e) => `${clock(e.minute)} ${e.comment}`).join("\n");
    // A week starts above its Sunday (newest first), and above today.
    const weekTop = day.getDay() === 0 || isToday;
    const monday = addDays(day, -((day.getDay() + 6) % 7));
    const f = { day: "numeric", month: "short" };
    const weekLabel = `Week ${isoWeek(day)} · ${monday.toLocaleDateString(this.ctx.lang, f)} – ${addDays(monday, 6).toLocaleDateString(this.ctx.lang, f)}`;
    const milk = this._bar(d.milk_ml ?? 0, this._usual(d.date, "milk_ml"), `${Math.round(d.milk_ml ?? 0)}<small>mL</small>`, C.bottle, `Milk ${Math.round(d.milk_ml ?? 0)} mL`);
    const sleep = this._bar(d.sleep_min ?? 0, this._usual(d.date, "sleep_min"), hmm(d.sleep_min), C.night, `Sleep ${hm(d.sleep_min ?? 0)}`);
    return `<div class="row grid-row${isToday ? " today" : ""}${weekTop ? " weektop" : ""}" data-week="${esc(weekLabel)}" data-date="${d.date}" role="link" tabindex="0" title="Open ${esc(main)} ${esc(sub)}">
      <div class="date"><b>${esc(main)}</b><span>${esc(sub)}</span></div>
      <svg class="strip" preserveAspectRatio="none">${svg}</svg>
      <div class="tot">
        ${milk}
        ${sleep}
        <span title="Feeds"><i style="background:${C.bottle}"></i>${n(d.feeds)}</span>
        <span title="Wet diapers"><i style="background:${C.wet}"></i>${n(d.wet)}</span>
        <span title="Poopy diapers"><i style="background:${C.poopy}"></i>${n(d.poopy)}</span>
      </div>
      <div class="notes${notes.length || photos ? "" : " none"}" title="${esc(notesText)}">${
        photos ? `<em class="photos" title="${photos} photo${photos === 1 ? "" : "s"}"><svg viewBox="0 0 16 13" aria-hidden="true"><rect x="0.5" y="2" width="15" height="10.5" rx="2.5"/><rect x="5" y="0.5" width="6" height="3" rx="1"/><circle cx="8" cy="7.2" r="2.6" class="lens"/></svg>${photos}</em>` : ""
      }${notes
        .map((e) => `<span><time>${clock(e.minute)}</time> ${esc(e.comment)}</span>`)
        .join(" ")}</div>
    </div>`;
  }

  _moveNow() {
    const row = this.shadowRoot.querySelector(`.row[data-date="${today()}"]`);
    if (!row) return;
    const x = pct(nowMin());
    row.querySelector(".now")?.setAttribute("x1", x);
    row.querySelector(".now")?.setAttribute("x2", x);
    const f = row.querySelector(".future");
    f?.setAttribute("x", x);
    f?.setAttribute("width", width(nowMin(), 1440));
  }

  _footer() {
    const foot = this.shadowRoot.getElementById("foot");
    if (!foot) return;
    if (this._error) {
      foot.innerHTML = `Couldn't load older days: ${esc(this._error)} <button class="btn" id="retry">Try again</button>`;
      foot.querySelector("#retry").onclick = () => {
        this._error = null;
        this._more();
      };
    } else if (this._next) {
      foot.innerHTML = this._loading ? `<span class="spinner"></span>` : "";
    } else if (this._firstDay) {
      const d = parseDate(this._firstDay).toLocaleDateString(this.ctx.lang, {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      });
      foot.innerHTML = `The log starts on ${esc(d)}.`;
    } else foot.innerHTML = "";
  }

  /** (Re)observe the sentinel: observe() reports the current state, so a
   *  still-visible sentinel after a page loads asks for the next one. */
  _watch() {
    this._observer?.disconnect();
    const sentinel = this.shadowRoot.getElementById("sentinel");
    if (!sentinel || !this._next || this._error) return;
    this._observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) this._more();
    }, { rootMargin: "0px 0px 600px 0px" });
    this._observer.observe(sentinel);
  }
}

const STYLE = `
  :host { container-type:inline-size; }
  .card { padding:12px 16px 8px; }
  .top { display:flex; justify-content:flex-end; margin-bottom:6px; }
  .grid-row { display:grid; grid-template-columns:84px minmax(0,1fr) auto minmax(140px, 22%); align-items:center; column-gap:12px; }
  .notes { font-size:12px; line-height:1.3; overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;
    overflow-wrap:anywhere; }
  .notes time { color:var(--secondary-text-color); font-variant-numeric:tabular-nums; font-size:11px; }
  .notes span { margin-right:8px; }
  .notes span::before { content:""; display:inline-block; width:7px; height:7px; border-radius:50%; background:${C.note};
    margin-right:5px; vertical-align:1px; }
  .head-notes { color:var(--secondary-text-color); font-size:12px; display:block; }
  .axis { position:sticky; top:0; z-index:2; background:var(--ha-card-background, var(--card-background-color, white));
    padding:6px 0 4px; border-bottom:1px solid var(--divider-color); margin-bottom:4px; }
  .hours { position:relative; height:16px; }
  .hours span { position:absolute; transform:translateX(-50%); font-size:12px; color:var(--secondary-text-color); }
  .hours span.first { transform:none; }
  .hours span.last { transform:translateX(-100%); }
  .tot { display:grid; grid-template-columns:96px 92px 40px 34px 40px; text-align:right; font-size:13px; font-variant-numeric:tabular-nums; }
  .barcell { display:inline-flex; align-items:center; justify-content:flex-end; gap:6px; }
  .barcell .val small { font-size:11px; color:var(--secondary-text-color); margin-left:1px; }
  .track { position:relative; width:42px; height:6px; border-radius:1px; background:var(--secondary-background-color); overflow:hidden; flex:none; }
  .track .fill { position:absolute; left:0; top:0; bottom:0; border-radius:1px; }
  .track .usual { position:absolute; left:66.7%; top:-1px; bottom:-1px; width:1.5px; background:var(--primary-text-color); opacity:.5; }
  .tot > span { display:inline-flex; align-items:center; justify-content:flex-end; gap:4px; }
  .tot small { display:none; font-size:11px; color:var(--secondary-text-color); margin-left:-2px; }
  .tot i { width:8px; height:8px; border-radius:2px; display:none; flex:none; }
  .head-tot { color:var(--secondary-text-color); font-size:12px; }
  .zero { color:var(--disabled-text-color, var(--secondary-text-color)); }
  .row { padding:5px 0; border-radius:2px; cursor:pointer; outline:none; position:relative; }
  #rows .row:nth-child(even) { background:color-mix(in srgb, var(--secondary-background-color) 45%, transparent); }
  .row.weektop { margin-top:26px; }
  .row.weektop::before { content:attr(data-week); position:absolute; left:4px; right:0; top:-22px; font-size:12px; font-weight:500;
    color:var(--secondary-text-color); border-bottom:1px solid var(--divider-color); padding-bottom:3px; }
  #rows .row.weektop:first-child { margin-top:22px; }
  .row:hover, .row:focus-visible { background:var(--secondary-background-color); }
  .row:focus-visible { box-shadow:0 0 0 2px var(--primary-color) inset; }
  .date { display:flex; flex-direction:column; line-height:1.15; font-size:13px; padding-left:4px; }
  .date b { font-weight:500; }
  .date span { color:var(--secondary-text-color); font-size:12px; }
  .today .date b { color:var(--primary-color); }
  .notes .photos { display:inline-flex; align-items:center; gap:4px; vertical-align:1px; margin-right:8px; padding:0 7px 0 6px;
    border-radius:10px; font-style:normal; font-size:11px; font-weight:500; line-height:16px; color:#fff; background:#6fa8dc; }
  .notes .photos svg { width:12px; height:10px; fill:currentColor; }
  .notes .photos .lens { fill:#6fa8dc; }
  .strip { width:100%; height:50px; display:block; overflow:visible; }
  .lanebg { fill:var(--secondary-background-color); opacity:.6; }
  .tick { stroke:var(--divider-color); stroke-width:1; opacity:.55; }
  .tick.major { opacity:1; }
  g.active rect { opacity:.75; }
  .future { fill:var(--card-background-color, white); opacity:.45; }
  .foot { text-align:center; color:var(--secondary-text-color); font-size:13px; padding:12px 0 6px; min-height:20px; }
  #sentinel { height:1px; }
  @container (max-width: 640px) {
    .card { padding:10px 10px 6px; }
    .top { justify-content:flex-start; }
    .grid-row { grid-template-columns:minmax(0,1fr); row-gap:3px; }
    .axis .date, .head-tot, .head-notes { display:none; }
    .row { grid-template-columns:auto minmax(0,1fr); padding:6px 2px; }
    .row .date { flex-direction:row; gap:6px; align-items:baseline; padding-left:2px; }
    .row .strip { grid-column:1 / -1; grid-row:2; height:50px; }
    .track { display:none; }
    .tot { gap:9px; }
    .row .tot { display:flex; justify-content:flex-end; gap:9px; font-size:12px; }
    .tot i { display:inline-block; }
    .tot small { display:inline; }
    .row .notes { grid-column:1 / -1; grid-row:3; padding-left:2px; }
    .row .notes.none { display:none; }
  }
`;

if (!customElements.get("junior-rhythm-tab")) customElements.define("junior-rhythm-tab", RhythmTab);
