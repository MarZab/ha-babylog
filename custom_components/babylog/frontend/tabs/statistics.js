// Statistics tab: one bar chart over the whole history (babylog/statistics),
// per day, week or month.
//
// Metrics are toggled with chips. They come in three units (mL, count, time),
// and the chart has one y axis: chips of the same unit add up side by side
// (e.g. feeds + wet + poopy), a chip of another unit switches the chart to it.
// Sleep is one bar stacked night + naps. Weeks and months show the average
// per logged day by default (comparable even when a period is partial), or
// totals. Partial periods (before the log starts, or still running) are
// faded and hatched. Older / Newer pages through the history; tap or hover a
// bar for its dates and values. The choices stay while the panel is open.

import { BASE_STYLE, C, JuniorTab, addDays, esc, hm, isoDate, niceMax, parseDate } from "../common.js";

const METRICS = [
  { id: "milk", label: "Milk", unit: "ml", color: C.bottle, parts: [["milk_ml", "Milk", C.bottle]] },
  { id: "feeds", label: "Feeds", unit: "count", color: C.feed, parts: [["feeds", "Feeds", C.feed]] },
  { id: "sleep", label: "Sleep", unit: "time", color: C.sleep, parts: [["night_sleep_min", "Night", C.night], ["day_sleep_min", "Naps", C.sleep]] },
  { id: "wet", label: "Wet", unit: "count", color: C.wet, parts: [["wet", "Wet", C.wet]] },
  { id: "poopy", label: "Poopy", unit: "count", color: C.poopy, parts: [["poopy", "Poopy", C.poopy]] },
  { id: "diapers", label: "Diapers", unit: "count", color: "#8aaed6", parts: [["diapers", "Diapers", "#8aaed6"]] },
];
const BY_ID = Object.fromEntries(METRICS.map((m) => [m.id, m]));
const UNIT_NAME = { ml: "mL", count: "count", time: "time" };
const PERIODS = [
  ["day", "Daily"],
  ["week", "Weekly"],
  ["month", "Monthly"],
];

// Remembered while the panel is open (module state outlives the tab element).
const STATE = { period: "day", metrics: ["milk"], mode: "avg" };

/** Partial for display: before the log starts, or still running (today). */
const isPartial = (b) => b.partial || b.end > isoDate(new Date());
const round1 = (v) => Math.round(v * 10) / 10;
const num = (v, lang) => Number(v).toLocaleString(lang, { maximumFractionDigits: 1 });

class StatisticsTab extends JuniorTab {
  constructor() {
    super();
    this._data = null; // {period, buckets (oldest first), next, first_day}
    this._fromRight = 0; // scroll distance from the newest end, kept across re-renders
    this._sel = null; // selected bucket start
    this._seq = 0;
    this._width = 0;
    this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
    this.shadowRoot.addEventListener("pointerover", (ev) => {
      const hit = ev.target.closest?.("[data-b]");
      if (hit && ev.pointerType === "mouse" && hit.dataset.b !== this._sel) this._select(hit.dataset.b);
    });
    this._ro = new ResizeObserver(() => {
      const w = Math.round(this.clientWidth);
      if (w && Math.abs(w - this._width) > 8) {
        this._width = w;
        if (this._data) this._render();
      }
    });
  }

  connectedCallback() {
    this._ro.observe(this);
  }

  disconnectedCallback() {
    this._ro.disconnect();
  }

  load() {
    this._data = null;
    this._fromRight = 0;
    this._sel = null;
    this._error = null;
    this._render();
    this._fetch();
  }

  refresh() {
    this._fetch(true);
  }

  get _lang() {
    return this.ctx?.lang;
  }

  get _unit() {
    return BY_ID[STATE.metrics[0]].unit;
  }

  /** Width of one bucket in the chart (px). */
  get _slot() {
    return { day: 26, week: 44, month: 64 }[STATE.period];
  }

  /** Buckets that fill the visible chart about twice. */
  get _fill() {
    const w = this._width || this.clientWidth || 1000;
    return Math.min(120, Math.max(24, Math.ceil((w * 2) / this._slot)));
  }

  // MARK: data

  async _fetch(keep = false) {
    const seq = ++this._seq;
    const period = STATE.period;
    this._loading = true;
    if (!keep) this._render();
    try {
      const have = this._data?.period === period ? this._data.buckets.length : 0;
      const data = await this.ctx.ws("babylog/statistics", { period, count: Math.min(120, Math.max(have, this._fill)) });
      if (seq !== this._seq) return;
      if (keep && this._data?.period === period) {
        // Refresh: the newest buckets replace their old versions; older ones stay.
        const first = data.buckets[0]?.start;
        const older = this._data.buckets.filter((b) => !first || b.start < first);
        this._data = { ...data, buckets: [...older, ...data.buckets], next: older.length ? this._data.next : data.next };
      } else this._data = data;
      this._error = null;
    } catch (err) {
      if (seq !== this._seq) return;
      this._error = err.message ?? String(err);
    }
    this._loading = false;
    this._render();
  }

  /** Scrolled near the oldest end: load the period before (the scroll position stays). */
  async _older() {
    const d = this._data;
    if (!d?.next || this._loadingOlder) return;
    this._loadingOlder = true;
    const seq = this._seq;
    try {
      const more = await this.ctx.ws("babylog/statistics", { period: d.period, before: d.next, count: this._fill });
      if (seq !== this._seq || this._data !== d) return;
      this._data = { ...d, buckets: [...more.buckets, ...d.buckets], next: more.next };
    } catch (err) {
      this._error = err.message ?? String(err);
    } finally {
      this._loadingOlder = false;
    }
    this._render();
  }

  _all() {
    return this._data?.buckets ?? [];
  }

  _values(b, m) {
    if (!b.logged_days) return null;
    const div = STATE.period !== "day" && STATE.mode === "avg" ? b.logged_days : 1;
    return m.parts.map(([key, name, color]) => ({ value: b[key] / div, name, color }));
  }

  // MARK: events

  _onClick(ev) {
    const el = ev.target.closest("[data-act], [data-b]");
    if (!el) return;
    if (el.dataset.b) return this._select(el.dataset.b);
    const { act, v } = el.dataset;
    if (act === "period" && v !== STATE.period) {
      STATE.period = v;
      this.load();
    } else if (act === "mode" && v !== STATE.mode) {
      STATE.mode = v;
      this._render();
    } else if (act === "metric") {
      const m = BY_ID[v];
      if (m.unit !== this._unit) STATE.metrics = [v];
      else if (STATE.metrics.includes(v)) {
        if (STATE.metrics.length > 1) STATE.metrics = STATE.metrics.filter((x) => x !== v);
      } else STATE.metrics = METRICS.filter((x) => x.id === v || STATE.metrics.includes(x.id)).map((x) => x.id);
      this._render();
    } else if (act === "latest") {
      const sc = this.shadowRoot.querySelector(".scroller");
      if (sc) sc.scrollTo({ left: sc.scrollWidth, behavior: "smooth" });
    } else if (act === "day") {
      this.ctx.open("day", v);
    }
  }

  _select(start) {
    this._sel = start;
    const b = this._all().find((x) => x.start === start);
    if (!b) return;
    this.shadowRoot.querySelectorAll(".sel").forEach((e) => e.classList.toggle("on", e.dataset.b === start));
    const det = this.shadowRoot.getElementById("detail");
    if (det) det.innerHTML = this._detail(b);
  }

  // MARK: labels

  _range(b) {
    const lang = this._lang;
    const s = parseDate(b.start);
    const e = addDays(parseDate(b.end), -1);
    if (STATE.period === "day") return s.toLocaleDateString(lang, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
    if (STATE.period === "month") return s.toLocaleDateString(lang, { month: "long", year: "numeric" });
    const f = { day: "numeric", month: "short" };
    return `${s.toLocaleDateString(lang, f)} – ${e.toLocaleDateString(lang, { ...f, year: "numeric" })}`;
  }

  _xlabel(b, i) {
    const lang = this._lang;
    const d = parseDate(b.start);
    if (STATE.period === "month")
      return d.toLocaleDateString(lang, d.getMonth() === 0 || i === 0 ? { month: "short", year: "numeric" } : { month: "short" });
    if (STATE.period === "week") return d.toLocaleDateString(lang, { day: "numeric", month: "short" });
    return d.getDate() === 1 || i === 0 ? d.toLocaleDateString(lang, { day: "numeric", month: "short" }) : String(d.getDate());
  }

  _pageLabel(page) {
    if (!page.length) return "";
    const lang = this._lang;
    const s = parseDate(page[0].start);
    const e = addDays(parseDate(page[page.length - 1].end), -1);
    const f = STATE.period === "month" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short", year: "numeric" };
    return `${s.toLocaleDateString(lang, f)} – ${e.toLocaleDateString(lang, f)}`;
  }

  _fmt(v, unit, axis = false) {
    if (v == null) return "–";
    if (unit === "time") {
      if (axis && v % 60 === 0) return `${v / 60}h`;
      return hm(v);
    }
    if (unit === "ml") return `${num(Math.round(v), this._lang)}${axis ? "" : " mL"}`;
    return num(round1(v), this._lang);
  }

  _partialNote(b) {
    if (!isPartial(b)) return "";
    if (b.end > isoDate(new Date())) return "In progress: counted up to now";
    return `Partial: the log starts ${parseDate(this._data.first_day).toLocaleDateString(this._lang, { day: "numeric", month: "short" })}`;
  }

  // MARK: render

  _render() {
    if (!this.ctx) return;
    const daily = STATE.period === "day";
    const unit = this._unit;
    const all = this._all();
    const chips = METRICS.map((m, i) => {
      const on = STATE.metrics.includes(m.id);
      const sep = i && METRICS[i - 1].unit !== m.unit ? " gap" : "";
      return `<button class="chip${on ? " on" : ""}${m.unit !== unit ? " other" : ""}${sep}" data-act="metric" data-v="${m.id}"
        style="--c:${m.color}" aria-pressed="${on}" title="${esc(m.unit === unit ? `${m.label} (${UNIT_NAME[m.unit]})` : `Switch to ${m.label} (${UNIT_NAME[m.unit]})`)}"><i></i>${esc(m.label)}</button>`;
    }).join("");
    const seg = (act, items, cur) =>
      `<div class="seg">${items.map(([v, l]) => `<button data-act="${act}" data-v="${v}" class="${v === cur ? "on" : ""}">${l}</button>`).join("")}</div>`;
    const modeSeg = daily ? "" : seg("mode", [["avg", "Per day"], ["total", "Total"]], STATE.mode);
    const what = daily
      ? "Per day"
      : STATE.mode === "avg"
        ? `Average per logged day of each ${STATE.period}`
        : `Total per ${STATE.period}`;
    const unitLabel = { ml: "mL", count: STATE.metrics.length > 1 ? "count" : "", time: "hours" }[unit];

    let body;
    if (this._error) body = `<div class="empty">Couldn't load: ${esc(this._error)}</div>`;
    else if (!this._data) body = `<div class="empty"><span class="spinner"></span></div>`;
    else if (!all.length) body = `<div class="empty">Nothing logged yet.</div>`;
    else {
      if (!all.some((b) => b.start === this._sel)) this._sel = all[all.length - 1].start;
      body = `${this._chart(all)}
        <div class="range"><span class="plabel" id="range"></span><button class="btn" data-act="latest" id="latest" hidden>Latest ›</button></div>
        <div id="detail" class="detail">${this._detail(all.find((b) => b.start === this._sel))}</div>`;
    }

    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}${STYLE}</style>
      <ha-card>
        <div class="bar">
          ${seg("period", PERIODS, STATE.period)}
          ${modeSeg}
        </div>
        <div class="chips">${chips}</div>
        <div class="head sub">
          <div class="what">${esc(what)}${unitLabel ? ` · ${esc(unitLabel)}` : ""}</div>
          ${this._loading ? `<span class="spinner"></span>` : ""}
          ${this._legend(all)}
        </div>
        ${body}
      </ha-card>`;
    const sc = this.shadowRoot.querySelector(".scroller");
    if (sc) {
      // Keep the distance from the newest end (0: newest visible). Set again
      // after layout settles; only the user's scrolling changes the kept value.
      const place = () => (sc.scrollLeft = sc.scrollWidth - sc.clientWidth - this._fromRight);
      place();
      requestAnimationFrame(() => {
        place();
        sc.addEventListener("scroll", () => this._scrolled(sc, true), { passive: true });
        this._scrolled(sc, false);
      });
    }
  }

  /** Keep the position, label the visible range, and load older periods near the left end. */
  _scrolled(sc, byUser) {
    if (!sc.isConnected || !sc.clientWidth) return;
    if (byUser) this._fromRight = Math.max(0, sc.scrollWidth - sc.scrollLeft - sc.clientWidth);
    const all = this._all();
    const pad = Number(sc.dataset.pad || 0);
    const first = Math.max(0, Math.floor((sc.scrollLeft - pad) / this._slot));
    const last = Math.min(all.length - 1, Math.floor((sc.scrollLeft + sc.clientWidth - pad) / this._slot) - 1);
    const label = this.shadowRoot.getElementById("range");
    if (label) label.textContent = this._pageLabel(all.slice(first, Math.max(last, first) + 1));
    const latest = this.shadowRoot.getElementById("latest");
    if (latest) latest.hidden = this._fromRight < this._slot / 2;
    if (sc.scrollLeft < this._slot * 6 && this._data?.next) this._older();
  }

  _legend(page) {
    const items = STATE.metrics.flatMap((id) => BY_ID[id].parts.map(([, name, color]) => [name, color]));
    const partial = page.some(isPartial);
    return `<div class="legend">${items.map(([n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join("")}${
      partial ? `<span><i class="hatch"></i>Partial</span>` : ""
    }</div>`;
  }

  _chart(page) {
    const unit = this._unit;
    const metrics = STATE.metrics.map((id) => BY_ID[id]);
    const view = Math.max(this._width || this.clientWidth || 600, 300) - 32; // card padding
    const H = view < 500 ? 220 : 260;
    const L = 44, T = 10, B = 24;
    const plotH = H - T - B;
    const slot = this._slot;
    const viewW = view - L;
    const pad = Math.max(0, viewW - slot * page.length); // few buckets: keep the newest on the right
    const W = pad + slot * page.length;
    const rows = page.map((b) => metrics.map((m) => this._values(b, m)));
    const totals = rows.flatMap((r) => r.map((parts) => (parts ? parts.reduce((s, p) => s + p.value, 0) : 0)));
    let max = Math.max(...totals, 0);
    // Average over the complete periods loaded (one metric only).
    let avg = null;
    if (metrics.length === 1) {
      const full = rows.filter((r, i) => r[0] && !isPartial(page[i])).map((r) => r[0].reduce((s, p) => s + p.value, 0));
      if (full.length > 1) avg = full.reduce((s, v) => s + v, 0) / full.length;
    }
    if (unit === "time") max = Math.ceil(Math.max(max, 60) / 120) * 120; // whole 2 h steps
    else max = niceMax(unit === "count" ? Math.max(max, 4) : max);
    const y = (v) => T + plotH - (v / max) * plotH;
    const gw = Math.min(slot * 0.74, 22 * metrics.length + 10);
    const bw = gw / metrics.length;
    const every = Math.max(1, Math.ceil(46 / slot));
    const ticks = unit === "time" ? Math.min(max / 120, 6) : [4, 5, 3, 2, 6].find((t) => Number.isInteger(max / t)) ?? 4;

    // The y axis stays put; the bars scroll.
    let axis = "";
    for (let k = 0; k <= ticks; k++) {
      const v = (max / ticks) * k;
      axis += `<text x="${L - 6}" y="${y(v) + 4}" class="ylab">${esc(this._fmt(v, unit, true))}</text>`;
    }
    let svg = `<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="6" class="hatchline"/></pattern></defs>`;
    page.forEach((b, i) => {
      svg += `<rect x="${pad + slot * i}" y="${T}" width="${slot}" height="${plotH}" class="sel${b.start === this._sel ? " on" : ""}" data-b="${b.start}"/>`;
    });
    for (let k = 0; k <= ticks; k++) {
      const yy = y((max / ticks) * k);
      svg += `<line x1="0" x2="${W}" y1="${yy}" y2="${yy}" class="grid"/>`;
    }
    page.forEach((b, i) => {
      const x0 = pad + slot * i + (slot - gw) / 2;
      const part = isPartial(b);
      rows[i].forEach((parts, j) => {
        if (!parts) return;
        const x = x0 + bw * j + (metrics.length > 1 ? 0.5 : 0);
        const w = Math.max(bw - (metrics.length > 1 ? 1 : 0), 1.5);
        let acc = 0;
        const shown = parts.filter((p) => p.value > 0);
        shown.forEach((p, k) => {
          const y0 = y(acc), y1 = y(acc + p.value);
          const r = k === shown.length - 1 ? Math.min(3, w / 2, y0 - y1) : 0;
          const d = `M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 + r} V${y0} Z`;
          svg += `<path d="${d}" fill="${p.color}" class="${part ? "part" : ""}"/>`;
          if (part) svg += `<path d="${d}" fill="url(#hatch)"/>`;
          acc += p.value;
        });
      });
      const firstOfMonth = STATE.period === "day" && parseDate(b.start).getDate() === 1;
      if (i % every === 0 || firstOfMonth) {
        svg += `<text x="${pad + slot * i + slot / 2}" y="${H - 7}" class="xlab">${esc(this._xlabel(b, i))}</text>`;
      }
    });
    if (avg) {
      svg += `<line x1="0" x2="${W}" y1="${y(avg)}" y2="${y(avg)}" class="avg"/>`;
      axis += `<text x="${L - 6}" y="${y(avg) - 5}" class="avglab">avg</text>`;
      svg += `<title>avg ${esc(this._fmt(avg, unit))}</title>`;
    }
    // Hit areas on top, one per bucket (hover with a mouse, tap on a phone).
    page.forEach((b, i) => {
      const tip = `${this._range(b)}${isPartial(b) ? ` (${this._partialNote(b)})` : ""}`;
      svg += `<rect x="${pad + slot * i}" y="${T}" width="${slot}" height="${plotH + B}" class="hit" data-b="${b.start}"><title>${esc(tip)}</title></rect>`;
    });
    return `<div class="plot" style="height:${H}px">
      <svg class="yaxis" width="${L}" height="${H}">${axis}</svg>
      <div class="scroller" data-pad="${pad}"><svg width="${W}" height="${H}">${svg}</svg></div>
    </div>`;
  }

  _detail(b) {
    if (!b) return "";
    const daily = STATE.period === "day";
    const avg = !daily && STATE.mode === "avg";
    const note = this._partialNote(b);
    const logged = daily ? "" : `${b.logged_days} of ${b.days} days logged`;
    const per = (v, unit) => (b.logged_days ? this._fmt(v / b.logged_days, unit) : "–");
    const row = (m, main, sub = "") => {
      const on = STATE.metrics.includes(m.id);
      return `<div class="dv${on ? " on" : ""}"><div class="dl"><i style="background:${m.color}"></i>${esc(m.label)}</div>
        <div class="dn">${esc(main)}</div>${sub ? `<div class="ds">${esc(sub)}</div>` : ""}</div>`;
    };
    // Main value as the chart shows it; the other one (total / per day) below.
    const val = (key, unit) => {
      if (!b.logged_days) return ["–", ""];
      if (daily) return [this._fmt(b[key], unit), ""];
      return avg ? [`${per(b[key], unit)} / day`, `${this._fmt(b[key], unit)} total`] : [this._fmt(b[key], unit), `${per(b[key], unit)} / day`];
    };
    const v = (key, unit) => val(key, unit);
    const night = avg ? per(b.night_sleep_min, "time") : this._fmt(b.night_sleep_min, "time");
    const naps = avg ? per(b.day_sleep_min, "time") : this._fmt(b.day_sleep_min, "time");
    const [sMain, sOther] = v("sleep_min", "time");
    const [fMain, fOther] = v("feeds", "count");
    const feedSub = [`${b.bottles} bottles · ${b.breast_feeds} breast`, fOther].filter(Boolean).join(" · ");
    const [mMain, mOther] = v("milk_ml", "ml");
    return `
      <div class="dhead">
        <div class="dtitle">${esc(this._range(b))}</div>
        <div class="dsub">${esc([logged, note].filter(Boolean).join(" · "))}</div>
        ${daily && b.logged_days ? `<button class="link" data-act="day" data-v="${b.start}">Open day ›</button>` : ""}
      </div>
      ${
        b.logged_days
          ? `<div class="dgrid">
        ${row(BY_ID.milk, mMain, mOther)}
        ${row(BY_ID.feeds, fMain, feedSub)}
        ${row(BY_ID.sleep, sMain, `night ${night} · naps ${naps}${sOther ? ` · ${sOther}` : ""} · longest ${hm(b.longest_sleep_min)}`)}
        ${row(BY_ID.wet, ...v("wet", "count"))}
        ${row(BY_ID.poopy, ...v("poopy", "count"))}
        ${row(BY_ID.diapers, ...v("diapers", "count"))}
      </div>`
          : `<div class="empty">Nothing logged.</div>`
      }`;
  }
}

const STYLE = `
  .bar { display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; margin-bottom:12px; }
  .seg { display:inline-flex; background:var(--card-background-color); border:1px solid var(--divider-color); border-radius:20px; padding:3px; }
  .seg button { border:0; background:none; color:var(--primary-text-color); font:inherit; font-size:14px; padding:5px 12px;
    border-radius:16px; cursor:pointer; }
  .seg button.on { background:var(--primary-color); color:var(--text-primary-color, white); }
  .chips { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px; }
  .chip { display:inline-flex; align-items:center; gap:6px; border:1px solid var(--divider-color); background:none;
    color:var(--primary-text-color); font:inherit; font-size:13px; border-radius:16px; padding:4px 11px; cursor:pointer; }
  .chip.gap { margin-left:10px; }
  .chip i { width:10px; height:10px; border-radius:3px; border:1.5px solid var(--c); box-sizing:border-box; }
  .chip.on { border-color:var(--c); background:color-mix(in srgb, var(--c) 18%, transparent); }
  .chip.on i { background:var(--c); }
  .chip.other { color:var(--secondary-text-color); }
  .head.sub { margin-bottom:6px; }
  .what { font-size:13px; color:var(--secondary-text-color); flex:1; min-width:180px; }
  .legend i.hatch { background:repeating-linear-gradient(45deg, var(--secondary-text-color) 0 1.5px, transparent 1.5px 4px); opacity:.7; }
  .avglab { paint-order:stroke; stroke:var(--card-background-color); stroke-width:4px; stroke-linejoin:round; }
  .sel { fill:transparent; }
  .sel.on { fill:var(--secondary-background-color); opacity:.8; }
  .hit { fill:transparent; cursor:pointer; }
  path.part { opacity:.5; }
  .hatchline { stroke:var(--card-background-color); stroke-width:2.5; opacity:.8; }
  .empty { padding:40px 0; text-align:center; }
  .detail { border-top:1px solid var(--divider-color); margin-top:10px; padding-top:10px; min-height:90px; }
  .dhead { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 12px; margin-bottom:8px; }
  .dtitle { font-weight:500; font-size:15px; }
  .dsub { color:var(--secondary-text-color); font-size:13px; flex:1; }
  .dgrid { display:grid; grid-template-columns:repeat(auto-fit, minmax(140px, 1fr)); gap:8px 16px; }
  .dv { opacity:.75; }
  .dv.on { opacity:1; }
  .dl { display:flex; align-items:center; gap:6px; color:var(--secondary-text-color); font-size:13px; }
  .dl i { width:10px; height:10px; border-radius:3px; display:inline-block; }
  .dn { font-size:18px; font-weight:500; margin-top:2px; }
  .dv.on .dn { color:var(--primary-text-color); }
  .ds { color:var(--secondary-text-color); font-size:12px; margin-top:1px; }
  .plot { display:flex; }
  .yaxis { flex:none; overflow:visible; }
  .scroller { flex:1; min-width:0; overflow-x:auto; overflow-y:hidden; overscroll-behavior-x:contain; scrollbar-width:thin; }
  .scroller svg { display:block; }
  .range { display:flex; align-items:center; justify-content:center; gap:8px; margin-top:8px; min-height:30px; }
  .plabel { font-size:13px; color:var(--secondary-text-color); text-align:center; }
  @media (max-width: 480px) {
    ha-card { padding:12px; }
    .dgrid { grid-template-columns:repeat(2, minmax(0, 1fr)); }
  }
`;

if (!customElements.get("junior-statistics-tab")) customElements.define("junior-statistics-tab", StatisticsTab);
