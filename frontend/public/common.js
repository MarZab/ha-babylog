// Shared by the Junior panel shell (junior-panel.js) and its tabs (tabs/*.js):
// colours, formatting, the websocket API, charts and the base style. Plain ES
// module, no build step.

export const C = {
  sleep: "#a79ad9",
  night: "#7d6fc4",
  feed: "#f3a987",
  bottle: "#e8895f",
  left: "#f5bd9f",
  right: "#ee9a78",
  breast: "#f3a987",
  wet: "#6cc5ad",
  poopy: "#c99e62",
  note: "#e9cf6f",
};
export const FEED_LABEL = { bottle: "Bottle", left: "Left", right: "Right", breast: "Breast" };

// MARK: formatting

export const pad = (n) => String(n).padStart(2, "0");
export const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDate = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const hm = (min) => {
  if (min == null) return "–";
  const m = Math.round(min);
  const h = Math.floor(m / 60);
  return h ? `${h}h ${pad(m % 60)}m` : `${m}m`;
};
export const clock = (min) => `${pad(Math.floor(min / 60) % 24)}:${pad(Math.floor(min % 60))}`;
export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

// MARK: charts

/**
 * Stacked bar chart. buckets: [{label, title, stacks: [{value, color, name}]}]
 */
// Drawn at roughly its on-screen size (half-width card ≈ 520 px) so text stays
// readable; the SVG then scales uniformly.
export function barChart({ buckets, fmt = (v) => v, avg = null, width = 520, height = 220, labelEvery = 1 }) {
  const W = width, H = height, L = 46, R = 6, T = 12, B = 24;
  const plotW = W - L - R, plotH = H - T - B;
  const totals = buckets.map((b) => b.stacks.reduce((s, x) => s + x.value, 0));
  const max = niceMax(Math.max(...totals, avg ?? 0));
  const y = (v) => T + plotH - (v / max) * plotH;
  const slot = plotW / Math.max(buckets.length, 1);
  const bw = Math.max(2, Math.min(56, slot * 0.64));
  let svg = "";
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i, yy = y(v);
    svg += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" class="grid"/>`;
    svg += `<text x="${L - 8}" y="${yy + 4}" class="ylab">${esc(fmt(v))}</text>`;
  }
  buckets.forEach((b, i) => {
    const x = L + slot * i + (slot - bw) / 2;
    let acc = 0;
    const tip = `${b.title ?? b.label}: ` + b.stacks.filter((s) => s.value).map((s) => `${s.name} ${fmt(s.value)}`).join(", ");
    b.stacks.forEach((s, j) => {
      if (!s.value) return;
      const y0 = y(acc), y1 = y(acc + s.value);
      const top = j === b.stacks.length - 1 || b.stacks.slice(j + 1).every((n) => !n.value);
      const r = top ? Math.min(4, bw / 2) : 0;
      const h = y0 - y1;
      svg += top
        ? `<path d="M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${y0} Z" fill="${s.color}"><title>${esc(tip)}</title></path>`
        : `<rect x="${x}" y="${y1}" width="${bw}" height="${h}" fill="${s.color}"><title>${esc(tip)}</title></rect>`;
      acc += s.value;
    });
    if (i % labelEvery === 0) {
      svg += `<text x="${x + bw / 2}" y="${H - 8}" class="xlab">${esc(b.label)}</text>`;
    }
  });
  if (avg) {
    svg += `<line x1="${L}" x2="${W - R}" y1="${y(avg)}" y2="${y(avg)}" class="avg"/>`;
    svg += `<text x="${W - R}" y="${y(avg) - 5}" class="avglab">avg ${esc(fmt(avg))}</text>`;
  }
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" style="aspect-ratio:${W}/${H}">${svg}</svg>`;
}

/** 24-hour timeline, one row per day: sleep and feed bars, diaper/note markers. */
export function rhythmChart(data, dayLabel) {
  const days = data.days.length;
  const rowH = days === 1 ? 64 : days <= 7 ? 30 : 16;
  const gap = days === 1 ? 0 : days <= 7 ? 8 : 4;
  const W = 1000, L = days === 1 ? 8 : 62, R = 8, T = 22;
  const H = T + days * (rowH + gap) + 4;
  const x = (min) => L + (Math.min(Math.max(min, 0), 1440) / 1440) * (W - L - R);
  let svg = "";
  for (let h = 0; h <= 24; h += 3) {
    svg += `<line x1="${x(h * 60)}" x2="${x(h * 60)}" y1="${T - 4}" y2="${H}" class="grid"/>`;
    svg += `<text x="${x(h * 60)}" y="${T - 8}" class="xlab">${pad(h % 24)}:00</text>`;
  }
  const [ns, ne] = [data.night.start, data.night.end].map((t) => {
    const [a, b] = t.split(":").map(Number);
    return a * 60 + b;
  });
  data.days.forEach((d, i) => {
    const top = T + i * (rowH + gap);
    svg += `<rect x="${x(0)}" y="${top}" width="${x(ne) - x(0)}" height="${rowH}" class="nightbg"/>`;
    svg += `<rect x="${x(ns)}" y="${top}" width="${x(1440) - x(ns)}" height="${rowH}" class="nightbg"/>`;
    svg += `<rect x="${x(0)}" y="${top}" width="${x(1440) - x(0)}" height="${rowH}" class="rowbg"/>`;
    if (days > 1) svg += `<text x="${L - 8}" y="${top + rowH / 2 + 4}" class="ylab">${esc(dayLabel(d.date))}</text>`;
  });
  for (const s of data.segments) {
    const top = T + s.day * (rowH + gap);
    const sleep = s.kind === "sleep";
    const h = sleep ? rowH : rowH * 0.46;
    const yy = sleep ? top : top + (rowH - h) / 2;
    const w = Math.max(x(s.end) - x(s.start), 2.5);
    const color = sleep ? C.sleep : C[s.type] ?? C.feed;
    const tip = `${sleep ? "Sleep" : FEED_LABEL[s.type] ?? "Feed"} ${clock(s.start)}–${s.active ? "now" : clock(s.end)} (${hm(s.end - s.start)})${s.amount_ml ? `, ${s.amount_ml} mL` : ""}`;
    svg += `<rect x="${x(s.start)}" y="${yy}" width="${w}" height="${h}" rx="${Math.min(4, h / 2)}" fill="${color}" class="${s.active ? "active" : ""}"><title>${esc(tip)}</title></rect>`;
  }
  for (const e of data.events) {
    const top = T + e.day * (rowH + gap);
    const cx = x(e.minute);
    if (e.kind === "diaper") {
      const color = e.pooped ? C.poopy : C.wet;
      const r = Math.max(3, Math.min(6, rowH / 5));
      const tip = `Diaper ${clock(e.minute)}: ${[e.wet && "wet", e.pooped && "poopy"].filter(Boolean).join(" + ")}`;
      svg += `<circle cx="${cx}" cy="${top + rowH - r - 1}" r="${r}" fill="${color}" class="marker"><title>${esc(tip)}</title></circle>`;
    } else if (e.kind === "comment") {
      svg += `<path d="M${cx - 4},${top + 1} h8 l-4,6 z" fill="${C.note}"><title>${esc(`${clock(e.minute)} ${e.comment ?? ""}`)}</title></path>`;
    }
  }
  const nowDay = data.days.findIndex((d) => d.date === today());
  if (nowDay >= 0) {
    const nx = x(nowMinutes());
    const top = T + nowDay * (rowH + gap);
    svg += `<line x1="${nx}" x2="${nx}" y1="${top - 3}" y2="${top + rowH + 3}" class="now"/>`;
  }
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" style="aspect-ratio:${W}/${H}">${svg}</svg>`;
}

export const legend = (items) =>
  `<div class="legend">${items.map(([name, color]) => `<span><i style="background:${color}"></i>${esc(name)}</span>`).join("")}</div>`;

/** Summary tile; with `pct` (Day view) it fills up from the bottom to that %
 *  of a usual day (the average over the week before), e.g. milk so far today. */
export function tile(label, value, sub, color, pct = null) {
  const fill = pct == null ? "" : `<div class="fill" style="height:${Math.min(pct, 100)}%;background:${color}"></div>`;
  const badge =
    pct == null
      ? ""
      : `<span class="pct" title="Compared with the average day in the week before">${pct}%${pct > 100 ? " ↑" : ""} of usual</span>`;
  return `<ha-card class="tile">${fill}<div class="tin"><div class="tlabel"><i style="background:${color}"></i>${esc(label)}${badge}</div><div class="tvalue">${esc(value)}</div><div class="tsub">${esc(sub)}</div></div></ha-card>`;
}

// MARK: Home Assistant's time zone
// Stored times are UTC; everything shown (times, "today", "now") is in Home
// Assistant's time zone, whatever the browser's is. The shell sets it.

export const HA = { tz: undefined };
export const setTimeZone = (tz) => {
  HA.tz = tz || undefined;
};

function haParts(date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: HA.tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(date).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** Today's date ("YYYY-MM-DD") in Home Assistant's time zone. */
export const today = () => haParts(new Date()).date;
/** Minutes since midnight now, in Home Assistant's time zone. */
export const nowMinutes = () => haParts(new Date()).minutes;
/** Clock time of an ISO timestamp in Home Assistant's time zone, e.g. "14:05". */
export const timeOf = (iso, lang) => new Date(iso).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", timeZone: HA.tz });

/** Base style for a tab's shadow root: cards, headings, chart text, tiles. */
export const BASE_STYLE = `
  :host { display:block; color:var(--primary-text-color);
    --junior-night-bg: color-mix(in srgb, ${C.night} 10%, transparent); }
  ha-card { display:block; padding:16px; box-sizing:border-box; }
  .msg, .empty { color:var(--secondary-text-color); font-size:14px; }
  .head { display:flex; align-items:center; flex-wrap:wrap; gap:8px 16px; margin-bottom:10px; }
  h2 { font-size:16px; font-weight:500; margin:0; flex:1; }
  .unit { color:var(--secondary-text-color); font-size:13px; }
  .legend { display:flex; flex-wrap:wrap; gap:4px 12px; font-size:12px; color:var(--secondary-text-color); }
  .legend span { display:inline-flex; align-items:center; gap:5px; }
  .tlabel i, .legend i { width:10px; height:10px; border-radius:3px; display:inline-block; flex:none; }
  .chart { width:100%; height:auto; display:block; overflow:visible; }
  .grid line, line.grid { stroke:var(--divider-color); stroke-width:1; }
  .ylab { fill:var(--secondary-text-color); font-size:12px; text-anchor:end; }
  .xlab { fill:var(--secondary-text-color); font-size:12px; text-anchor:middle; }
  .avg { stroke:var(--primary-text-color); stroke-dasharray:5 5; opacity:.45; }
  .avglab { fill:var(--secondary-text-color); font-size:12px; text-anchor:end; }
  .rowbg { fill:var(--secondary-background-color); opacity:.35; }
  .nightbg { fill:var(--junior-night-bg); }
  .now { stroke:var(--error-color, #db4437); stroke-width:2; }
  rect.active { opacity:.8; }
  .marker { stroke:var(--card-background-color); stroke-width:1.5; }
  .evlab { fill:var(--primary-text-color); font-size:12px; font-weight:500; }
  .tile { padding:14px 16px; position:relative; overflow:hidden; }
  .tlabel { display:flex; align-items:center; gap:8px; color:var(--secondary-text-color); font-size:14px; }
  .tvalue { font-size:26px; font-weight:500; margin-top:6px; }
  .tsub { color:var(--secondary-text-color); font-size:13px; margin-top:2px; }
  .tile .fill { position:absolute; left:0; right:0; bottom:0; opacity:.18; transition:height .4s; }
  .tile .tin { position:relative; }
  .pct { margin-left:auto; font-size:12px; color:var(--secondary-text-color); }
  button.link { border:0; background:none; color:var(--primary-color); font:inherit; cursor:pointer; padding:0; }
  .btn { border:1px solid var(--divider-color); background:none; color:var(--primary-color); font:inherit; font-size:14px;
    border-radius:16px; padding:5px 12px; cursor:pointer; }
  .btn:hover:not([disabled]) { background:var(--secondary-background-color); }
  .btn[disabled] { color:var(--disabled-text-color); cursor:default; }
  .spinner { width:16px; height:16px; border:2px solid var(--divider-color); border-top-color:var(--primary-color);
    border-radius:50%; animation:spin .8s linear infinite; display:inline-block; }
  @keyframes spin { to { transform:rotate(360deg); } }
  input, textarea, select { font:inherit; font-size:14px; padding:6px 8px; border-radius:8px; border:1px solid var(--divider-color);
    background:var(--card-background-color); color:var(--primary-text-color); box-sizing:border-box; }
`;

/**
 * Base class of a tab. The shell sets `ctx` (see JuniorPanel._ctx) and calls
 * `refresh()` when the app synced. A tab renders into its own shadow root.
 */
export class JuniorTab extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }
  set ctx(ctx) {
    const first = !this._ctx;
    const changed = !first && (ctx.babyId !== this._ctx.babyId || ctx.date !== this._ctx.date);
    this._ctx = ctx;
    if (first || changed) this.load();
  }
  get ctx() {
    return this._ctx;
  }
  /** (Re)load the tab's data; called on first show, baby/date change. */
  load() {}
  /** The app synced: reload what is shown (keep the scroll position). */
  refresh() {
    this.load();
  }
}
