// Statistics tab: one bar chart over the whole history (babylog/statistics), per day, week or
// month.
//
// Metrics are toggled with chips. They come in three units (mL, count, time), and the chart has
// one y axis: chips of the same unit add up side by side (e.g. feeds + wet + poopy), a chip of
// another unit switches the chart to it. Sleep is one bar stacked night + naps. Weeks and months
// show the average per logged day by default (comparable even when a period is partial), or
// totals. Partial periods (before the log starts, or still running) are faded and hatched. The
// chart scrolls back through the history (older periods load near the left end); tap or hover a
// bar for its dates and values. The choices stay while the panel is open.

import { css, html, nothing, svg, type SVGTemplateResult, type TemplateResult } from "lit";

import { addDays } from "../kit/dates.js";
import "../kit/ha/button.js";
import { baseStyles, C, day, dayOfMonth, errMsg, hm, JuniorTab, niceMax, spinner, today } from "./common.js";
import type { Bucket, StatisticsData } from "./types.js";

type Unit = "ml" | "count" | "time";
interface Metric {
  id: string;
  label: string;
  unit: Unit;
  color: string;
  parts: [string, string, string][]; // [bucket key, name, colour]
}

export const METRICS: Metric[] = [
  { id: "milk", label: "Milk", unit: "ml", color: C.bottle, parts: [["milk_ml", "Milk", C.bottle]] },
  { id: "feeds", label: "Feeds", unit: "count", color: C.feed, parts: [["feeds", "Feeds", C.feed]] },
  { id: "sleep", label: "Sleep", unit: "time", color: C.sleep, parts: [["night_sleep_min", "Night", C.night], ["day_sleep_min", "Naps", C.sleep]] },
  { id: "wet", label: "Wet", unit: "count", color: C.wet, parts: [["wet", "Wet", C.wet]] },
  { id: "poopy", label: "Poopy", unit: "count", color: C.poopy, parts: [["poopy", "Poopy", C.poopy]] },
  { id: "diapers", label: "Diapers", unit: "count", color: C.diapers, parts: [["diapers", "Diapers", C.diapers]] },
];
const BY_ID: Record<string, Metric> = Object.fromEntries(METRICS.map((m) => [m.id, m]));
const UNIT_NAME: Record<Unit, string> = { ml: "mL", count: "count", time: "time" };
const PERIODS: [string, string][] = [
  ["day", "Daily"],
  ["week", "Weekly"],
  ["month", "Monthly"],
];

// Remembered while the panel is open (module state outlives the tab element).
export const STATE: { period: string; metrics: string[]; mode: string } = { period: "day", metrics: ["milk"], mode: "avg" };

/** The metrics shown after a chip is pressed: another unit switches to it alone; one of the same
 * unit is added or taken away (the last one stays), in the chips' order. */
export function toggleMetric(shown: string[], id: string): string[] {
  const m = BY_ID[id];
  if (m.unit !== BY_ID[shown[0]].unit) return [id];
  if (shown.includes(id)) return shown.length > 1 ? shown.filter((x) => x !== id) : shown;
  return METRICS.filter((x) => x.id === id || shown.includes(x.id)).map((x) => x.id);
}

/** Partial for display: before the log starts, or still running (today). */
const isPartial = (b: Bucket): boolean => !!b.partial || b.end > today();
const round1 = (v: number) => Math.round(v * 10) / 10;
const num = (v: number, lang: string) => Number(v).toLocaleString(lang, { maximumFractionDigits: 1 });

export class StatisticsTab extends JuniorTab {
  _data: StatisticsData | null = null; // buckets oldest first
  _fromRight = 0; // scroll distance from the newest end, kept across re-renders
  _sel: string | null = null; // selected bucket start
  _seq = 0;
  _width = 0;
  _error: string | null = null;
  _loading = false;
  _loadingOlder = false;
  _ro: ResizeObserver;

  constructor() {
    super();
    this._ro = new ResizeObserver(() => {
      const w = Math.round(this.clientWidth);
      if (w && Math.abs(w - this._width) > 8) {
        this._width = w;
        if (this._data) this.requestUpdate();
      }
    });
  }

  connectedCallback(): void {
    super.connectedCallback();
    this._ro.observe(this);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this._ro.disconnect();
  }

  load(): void {
    this._data = null;
    this._fromRight = 0;
    this._sel = null;
    this._error = null;
    this.requestUpdate();
    void this._fetch();
  }

  refresh(): void {
    void this._fetch(true);
  }

  get _lang(): string {
    return this.ctx!.lang;
  }

  get _unit(): Unit {
    return BY_ID[STATE.metrics[0]].unit;
  }

  /** Width of one bucket in the chart (px). */
  get _slot(): number {
    return ({ day: 26, week: 44, month: 64 } as Record<string, number>)[STATE.period];
  }

  /** Buckets that fill the visible chart about twice. */
  get _fill(): number {
    const w = this._width || this.clientWidth || 1000;
    return Math.min(120, Math.max(24, Math.ceil((w * 2) / this._slot)));
  }

  // MARK: data

  async _fetch(keep = false): Promise<void> {
    const seq = ++this._seq;
    const period = STATE.period;
    this._loading = true;
    if (!keep) this.requestUpdate();
    try {
      const have = this._data?.period === period ? this._data.buckets.length : 0;
      const data = await this.ctx!.ws<StatisticsData>("babylog/statistics", { period, count: Math.min(120, Math.max(have, this._fill)) });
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
      this._error = errMsg(err);
    }
    this._loading = false;
    this.requestUpdate();
  }

  /** Scrolled near the oldest end: load the period before (the scroll position stays). */
  async _older(): Promise<void> {
    const d = this._data;
    if (!d?.next || this._loadingOlder) return;
    this._loadingOlder = true;
    const seq = this._seq;
    try {
      const more = await this.ctx!.ws<StatisticsData>("babylog/statistics", { period: d.period, before: d.next, count: this._fill });
      if (seq !== this._seq || this._data !== d) return;
      this._data = { ...d, buckets: [...more.buckets, ...d.buckets], next: more.next };
    } catch (err) {
      this._error = errMsg(err);
    } finally {
      this._loadingOlder = false;
    }
    this.requestUpdate();
  }

  _all(): Bucket[] {
    return this._data?.buckets ?? [];
  }

  _values(b: Bucket, m: Metric): { value: number; name: string; color: string }[] | null {
    if (!b.logged_days) return null;
    const div = STATE.period !== "day" && STATE.mode === "avg" ? b.logged_days : 1;
    return m.parts.map(([key, name, color]) => ({ value: (b[key] as number) / div, name, color }));
  }

  // MARK: actions

  _period(v: string): void {
    if (v === STATE.period) return;
    STATE.period = v;
    this.load();
  }

  _mode(v: string): void {
    if (v === STATE.mode) return;
    STATE.mode = v;
    this.requestUpdate();
  }

  _metric(id: string): void {
    STATE.metrics = toggleMetric(STATE.metrics, id);
    this.requestUpdate();
  }

  _latest(): void {
    const sc = this.shadowRoot?.querySelector<HTMLElement>(".scroller");
    sc?.scrollTo({ left: sc.scrollWidth, behavior: "smooth" });
  }

  _select(start: string): void {
    if (start === this._sel) return;
    this._sel = start;
    this.requestUpdate();
  }

  // MARK: labels

  _range(b: Bucket): string {
    const lang = this._lang;
    if (STATE.period === "day") return day(b.start, lang, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
    if (STATE.period === "month") return day(b.start, lang, { month: "long", year: "numeric" });
    const f: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
    return `${day(b.start, lang, f)} – ${day(addDays(b.end, -1), lang, { ...f, year: "numeric" })}`;
  }

  _xlabel(b: Bucket, i: number): string {
    const lang = this._lang;
    if (STATE.period === "month")
      return day(b.start, lang, b.start.slice(5, 7) === "01" || i === 0 ? { month: "short", year: "numeric" } : { month: "short" });
    if (STATE.period === "week") return day(b.start, lang, { day: "numeric", month: "short" });
    return dayOfMonth(b.start) === 1 || i === 0 ? day(b.start, lang, { day: "numeric", month: "short" }) : String(dayOfMonth(b.start));
  }

  _pageLabel(page: Bucket[]): string {
    if (!page.length) return "";
    const lang = this._lang;
    const f: Intl.DateTimeFormatOptions =
      STATE.period === "month" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short", year: "numeric" };
    return `${day(page[0].start, lang, f)} – ${day(addDays(page[page.length - 1].end, -1), lang, f)}`;
  }

  _fmt(v: number | null | undefined, unit: Unit, axis = false): string {
    if (v == null) return "–";
    if (unit === "time") {
      if (axis && v % 60 === 0) return `${v / 60}h`;
      return hm(v);
    }
    if (unit === "ml") return `${num(Math.round(v), this._lang)}${axis ? "" : " mL"}`;
    return num(round1(v), this._lang);
  }

  _partialNote(b: Bucket): string {
    if (!isPartial(b)) return "";
    if (b.end > today()) return "In progress: counted up to now";
    return `Partial: the log starts ${day(this._data!.first_day!, this._lang, { day: "numeric", month: "short" })}`;
  }

  // MARK: render

  render() {
    if (!this.ctx) return nothing;
    const daily = STATE.period === "day";
    const unit = this._unit;
    const all = this._all();
    const chips = METRICS.map((m, i) => {
      const on = STATE.metrics.includes(m.id);
      const sep = i && METRICS[i - 1].unit !== m.unit ? " gap" : "";
      return html`<button class="chip${on ? " on" : ""}${m.unit !== unit ? " other" : ""}${sep}" data-v=${m.id} style="--c:${m.color}"
        aria-pressed=${String(on)} title=${m.unit === unit ? `${m.label} (${UNIT_NAME[m.unit]})` : `Switch to ${m.label} (${UNIT_NAME[m.unit]})`}
        @click=${() => this._metric(m.id)}><i></i>${m.label}</button>`;
    });
    const seg = (items: [string, string][], cur: string, pick: (v: string) => void) =>
      html`<div class="seg">${items.map(([v, l]) => html`<button data-v=${v} class=${v === cur ? "on" : ""} @click=${() => pick(v)}>${l}</button>`)}</div>`;
    const what = daily ? "Per day" : STATE.mode === "avg" ? `Average per logged day of each ${STATE.period}` : `Total per ${STATE.period}`;
    const unitLabel = { ml: "mL", count: STATE.metrics.length > 1 ? "count" : "", time: "hours" }[unit];

    let body: TemplateResult;
    if (this._error) body = html`<div class="empty">Couldn't load: ${this._error}</div>`;
    else if (!this._data) body = html`<div class="empty">${spinner()}</div>`;
    else if (!all.length) body = html`<div class="empty">Nothing logged yet.</div>`;
    else {
      if (!all.some((b) => b.start === this._sel)) this._sel = all[all.length - 1].start;
      body = html`${this._chart(all)}
        <div class="range"><span class="plabel" id="range"></span>
          <ha-button class="btn latest" appearance="outlined" hidden @click=${() => this._latest()}>Latest ›</ha-button></div>
        <div id="detail" class="detail">${this._detail(all.find((b) => b.start === this._sel))}</div>`;
    }

    return html`<div class="card stats">
      <div class="bar">
        ${seg(PERIODS, STATE.period, (v) => this._period(v))}
        ${daily ? nothing : seg([["avg", "Per day"], ["total", "Total"]], STATE.mode, (v) => this._mode(v))}
      </div>
      <div class="chips">${chips}</div>
      <div class="head sub">
        <div class="what">${what}${unitLabel ? ` · ${unitLabel}` : ""}</div>
        ${this._loading ? spinner() : nothing}
        ${this._legend(all)}
      </div>
      ${body}
    </div>`;
  }

  protected updated(): void {
    const sc = this.shadowRoot?.querySelector<HTMLElement>(".scroller");
    if (!sc) return;
    // Keep the distance from the newest end (0: newest visible). Set again after layout settles;
    // only the user's scrolling changes the kept value.
    const place = () => (sc.scrollLeft = sc.scrollWidth - sc.clientWidth - this._fromRight);
    place();
    requestAnimationFrame(() => {
      place();
      this._scrolled(sc, false);
    });
  }

  /** Keep the position, label the visible range, and load older periods near the left end. */
  _scrolled(sc: HTMLElement, byUser: boolean): void {
    if (!sc.isConnected || !sc.clientWidth) return;
    if (byUser) this._fromRight = Math.max(0, sc.scrollWidth - sc.scrollLeft - sc.clientWidth);
    const all = this._all();
    const pad = Number(sc.dataset.pad || 0);
    const first = Math.max(0, Math.floor((sc.scrollLeft - pad) / this._slot));
    const last = Math.min(all.length - 1, Math.floor((sc.scrollLeft + sc.clientWidth - pad) / this._slot) - 1);
    const label = this.shadowRoot?.getElementById("range");
    if (label) label.textContent = this._pageLabel(all.slice(first, Math.max(last, first) + 1));
    const latest = this.shadowRoot?.querySelector<HTMLElement>(".latest");
    if (latest) latest.hidden = this._fromRight < this._slot / 2;
    if (sc.scrollLeft < this._slot * 6 && this._data?.next) void this._older();
  }

  _legend(page: Bucket[]): TemplateResult {
    const items = STATE.metrics.flatMap((id) => BY_ID[id].parts.map(([, name, color]) => [name, color] as const));
    const partial = page.some(isPartial);
    return html`<div class="legend">${items.map(([n, c]) => html`<span><i style="background:${c}"></i>${n}</span>`)}${
      partial ? html`<span><i class="hatch"></i>Partial</span>` : nothing
    }</div>`;
  }

  _chart(page: Bucket[]): TemplateResult {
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
    let avg: number | null = null;
    if (metrics.length === 1) {
      const full = rows.filter((r, i) => r[0] && !isPartial(page[i])).map((r) => r[0]!.reduce((s, p) => s + p.value, 0));
      if (full.length > 1) avg = full.reduce((s, v) => s + v, 0) / full.length;
    }
    if (unit === "time") max = Math.ceil(Math.max(max, 60) / 120) * 120; // whole 2 h steps
    else max = niceMax(unit === "count" ? Math.max(max, 4) : max);
    const y = (v: number) => T + plotH - (v / max) * plotH;
    const gw = Math.min(slot * 0.74, 22 * metrics.length + 10);
    const bw = gw / metrics.length;
    const every = Math.max(1, Math.ceil(46 / slot));
    const ticks = unit === "time" ? Math.min(max / 120, 6) : ([4, 5, 3, 2, 6].find((t) => Number.isInteger(max / t)) ?? 4);

    // The y axis stays put; the bars scroll.
    const axis: SVGTemplateResult[] = [];
    for (let k = 0; k <= ticks; k++) {
      const v = (max / ticks) * k;
      axis.push(svg`<text x=${L - 6} y=${y(v) + 4} class="ylab">${this._fmt(v, unit, true)}</text>`);
    }
    const parts: SVGTemplateResult[] = [
      svg`<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="6" class="hatchline"/></pattern></defs>`,
    ];
    page.forEach((b, i) => {
      parts.push(svg`<rect x=${pad + slot * i} y=${T} width=${slot} height=${plotH} class="sel${b.start === this._sel ? " on" : ""}" data-b=${b.start}/>`);
    });
    for (let k = 0; k <= ticks; k++) {
      const yy = y((max / ticks) * k);
      parts.push(svg`<line x1="0" x2=${W} y1=${yy} y2=${yy} class="grid"/>`);
    }
    page.forEach((b, i) => {
      const x0 = pad + slot * i + (slot - gw) / 2;
      const part = isPartial(b);
      rows[i].forEach((ps, j) => {
        if (!ps) return;
        const x = x0 + bw * j + (metrics.length > 1 ? 0.5 : 0);
        const w = Math.max(bw - (metrics.length > 1 ? 1 : 0), 1.5);
        let acc = 0;
        const shown = ps.filter((p) => p.value > 0);
        shown.forEach((p, k) => {
          const y0 = y(acc), y1 = y(acc + p.value);
          const r = k === shown.length - 1 ? Math.min(3, w / 2, y0 - y1) : 0;
          const d = `M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 + r} V${y0} Z`;
          parts.push(svg`<path d=${d} fill=${p.color} class=${part ? "bar part" : "bar"}/>`);
          if (part) parts.push(svg`<path d=${d} fill="url(#hatch)"/>`);
          acc += p.value;
        });
      });
      const firstOfMonth = STATE.period === "day" && dayOfMonth(b.start) === 1;
      if (i % every === 0 || firstOfMonth) parts.push(svg`<text x=${pad + slot * i + slot / 2} y=${H - 7} class="xlab">${this._xlabel(b, i)}</text>`);
    });
    if (avg) {
      parts.push(svg`<line x1="0" x2=${W} y1=${y(avg)} y2=${y(avg)} class="avg"/>`);
      axis.push(svg`<text x=${L - 6} y=${y(avg) - 5} class="avglab">avg</text>`);
      parts.push(svg`<title>avg ${this._fmt(avg, unit)}</title>`);
    }
    // Hit areas on top, one per bucket (hover with a mouse, tap on a phone).
    page.forEach((b, i) => {
      const tip = `${this._range(b)}${isPartial(b) ? ` (${this._partialNote(b)})` : ""}`;
      parts.push(svg`<rect x=${pad + slot * i} y=${T} width=${slot} height=${plotH + B} class="hit" data-b=${b.start}
        @click=${() => this._select(b.start)}
        @pointerover=${(ev: PointerEvent) => {
          if (ev.pointerType === "mouse") this._select(b.start);
        }}><title>${tip}</title></rect>`);
    });
    return html`<div class="plot" style="height:${H}px">
      <svg class="yaxis" width=${L} height=${H}>${axis}</svg>
      <div class="scroller" data-pad=${pad} @scroll=${(ev: Event) => this._scrolled(ev.currentTarget as HTMLElement, true)}>
        <svg width=${W} height=${H}>${parts}</svg>
      </div>
    </div>`;
  }

  _detail(b: Bucket | undefined): TemplateResult | typeof nothing {
    if (!b) return nothing;
    const daily = STATE.period === "day";
    const avg = !daily && STATE.mode === "avg";
    const note = this._partialNote(b);
    const logged = daily ? "" : `${b.logged_days} of ${b.days} days logged`;
    const per = (v: number, unit: Unit) => (b.logged_days ? this._fmt(v / b.logged_days, unit) : "–");
    const row = (m: Metric, main: string, sub = "") => {
      const on = STATE.metrics.includes(m.id);
      return html`<div class="dv${on ? " on" : ""}" data-m=${m.id}><div class="dl"><i style="background:${m.color}"></i>${m.label}</div>
        <div class="dn">${main}</div>${sub ? html`<div class="ds">${sub}</div>` : nothing}</div>`;
    };
    // Main value as the chart shows it; the other one (total / per day) below.
    const v = (key: string, unit: Unit): [string, string] => {
      const value = b[key] as number;
      if (!b.logged_days) return ["–", ""];
      if (daily) return [this._fmt(value, unit), ""];
      return avg ? [`${per(value, unit)} / day`, `${this._fmt(value, unit)} total`] : [this._fmt(value, unit), `${per(value, unit)} / day`];
    };
    const night = avg ? per(b.night_sleep_min, "time") : this._fmt(b.night_sleep_min, "time");
    const naps = avg ? per(b.day_sleep_min, "time") : this._fmt(b.day_sleep_min, "time");
    const [sMain, sOther] = v("sleep_min", "time");
    const [fMain, fOther] = v("feeds", "count");
    const feedSub = [`${b.bottles} bottles · ${b.breast_feeds} breast`, fOther].filter(Boolean).join(" · ");
    const [mMain, mOther] = v("milk_ml", "ml");
    return html`
      <div class="dhead">
        <div class="dtitle">${this._range(b)}</div>
        <div class="dsub">${[logged, note].filter(Boolean).join(" · ")}</div>
        ${daily && b.logged_days
          ? html`<ha-button class="link open-day" appearance="plain" size="s" @click=${() => this.ctx!.open("day", b.start)}>Open day ›</ha-button>`
          : nothing}
      </div>
      ${b.logged_days
        ? html`<div class="dgrid">
            ${row(BY_ID.milk, mMain, mOther)}
            ${row(BY_ID.feeds, fMain, feedSub)}
            ${row(BY_ID.sleep, sMain, `night ${night} · naps ${naps}${sOther ? ` · ${sOther}` : ""} · longest ${hm(b.longest_sleep_min)}`)}
            ${row(BY_ID.wet, ...v("wet", "count"))}
            ${row(BY_ID.poopy, ...v("poopy", "count"))}
            ${row(BY_ID.diapers, ...v("diapers", "count"))}
          </div>`
        : html`<div class="empty">Nothing logged.</div>`}`;
  }

  static styles = [
    baseStyles,
    css`
      .bar {
        display: flex;
        flex-wrap: wrap;
        gap: 8px 12px;
        align-items: center;
        margin-bottom: 12px;
      }
      .seg {
        display: inline-flex;
        background: var(--card-background-color);
        border: 1px solid var(--divider-color);
        border-radius: 20px;
        padding: 3px;
      }
      .seg button {
        border: 0;
        background: none;
        color: var(--primary-text-color);
        font: inherit;
        font-size: 14px;
        padding: 5px 12px;
        border-radius: 16px;
        cursor: pointer;
      }
      .seg button.on {
        background: var(--primary-color);
        color: var(--text-primary-color, white);
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 10px;
      }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 1px solid var(--divider-color);
        background: none;
        color: var(--primary-text-color);
        font: inherit;
        font-size: 13px;
        border-radius: 16px;
        padding: 4px 11px;
        cursor: pointer;
      }
      .chip.gap {
        margin-left: 10px;
      }
      .chip i {
        width: 10px;
        height: 10px;
        border-radius: 3px;
        border: 1.5px solid var(--c);
        box-sizing: border-box;
      }
      .chip.on {
        border-color: var(--c);
        background: color-mix(in srgb, var(--c) 18%, transparent);
      }
      .chip.on i {
        background: var(--c);
      }
      .chip.other {
        color: var(--secondary-text-color);
      }
      .head.sub {
        margin-bottom: 6px;
      }
      .what {
        font-size: 13px;
        color: var(--secondary-text-color);
        flex: 1;
        min-width: 180px;
      }
      .legend i.hatch {
        background: repeating-linear-gradient(45deg, var(--secondary-text-color) 0 1.5px, transparent 1.5px 4px);
        opacity: 0.7;
      }
      .avglab {
        paint-order: stroke;
        stroke: var(--card-background-color);
        stroke-width: 4px;
        stroke-linejoin: round;
      }
      .sel {
        fill: transparent;
      }
      .sel.on {
        fill: var(--secondary-background-color);
        opacity: 0.8;
      }
      .hit {
        fill: transparent;
        cursor: pointer;
      }
      path.part {
        opacity: 0.5;
      }
      .hatchline {
        stroke: var(--card-background-color);
        stroke-width: 2.5;
        opacity: 0.8;
      }
      .empty {
        padding: 40px 0;
        text-align: center;
      }
      .detail {
        border-top: 1px solid var(--divider-color);
        margin-top: 10px;
        padding-top: 10px;
        min-height: 90px;
      }
      .dhead {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 4px 12px;
        margin-bottom: 8px;
      }
      .dtitle {
        font-weight: 500;
        font-size: 15px;
      }
      .dsub {
        color: var(--secondary-text-color);
        font-size: 13px;
        flex: 1;
      }
      .dgrid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
        gap: 8px 16px;
      }
      .dv {
        opacity: 0.75;
      }
      .dv.on {
        opacity: 1;
      }
      .dl {
        display: flex;
        align-items: center;
        gap: 6px;
        color: var(--secondary-text-color);
        font-size: 13px;
      }
      .dl i {
        width: 10px;
        height: 10px;
        border-radius: 3px;
        display: inline-block;
      }
      .dn {
        font-size: 18px;
        font-weight: 500;
        margin-top: 2px;
      }
      .dv.on .dn {
        color: var(--primary-text-color);
      }
      .ds {
        color: var(--secondary-text-color);
        font-size: 12px;
        margin-top: 1px;
      }
      .plot {
        display: flex;
      }
      .yaxis {
        flex: none;
        overflow: visible;
      }
      .scroller {
        flex: 1;
        min-width: 0;
        overflow-x: auto;
        overflow-y: hidden;
        overscroll-behavior-x: contain;
        scrollbar-width: thin;
      }
      .scroller svg {
        display: block;
      }
      .range {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        margin-top: 8px;
        min-height: 30px;
      }
      .plabel {
        font-size: 13px;
        color: var(--secondary-text-color);
        text-align: center;
      }
      .latest[hidden] {
        display: none;
      }
      @media (max-width: 480px) {
        .stats {
          padding: 12px;
        }
        .dgrid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
    `,
  ];
}

if (!customElements.get("junior-statistics-tab")) customElements.define("junior-statistics-tab", StatisticsTab);
