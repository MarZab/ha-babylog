// Statistics tab: one bar chart over the whole history (babylog/statistics), per day, week or
// month: the chosen bar's value large on top with the average, the chart, and below it everything
// else about that day, week or month.
//
// Metrics are toggled with chips. They come in three units (mL, count, time), and the chart has
// one y axis: chips of the same unit add up side by side (e.g. feeds + wet + poopy), a chip of
// another unit switches the chart to it. Sleep is one bar stacked night + naps. Weeks and months
// show the average per logged day by default (comparable even when a period is partial), or
// totals. Partial periods (before the log starts, or still running) are the palest. The
// chart scrolls back through the history (older periods load near the left end); tap or hover a
// bar for its dates and values. The choices stay while the panel is open.

import { mdiChevronRight, mdiCounter } from "@mdi/js";
import { css, html, nothing, svg, type SVGTemplateResult, type TemplateResult } from "lit";

import { addDays } from "../kit/dates.js";
import "../kit/ha/button.js";
import { baseStyles, C, day, dayOfMonth, dot, errMsg, hm, ICON, icon, JuniorTab, largeText, legend, niceMax, spinner, type Tint, today } from "./common.js";
import type { Bucket, StatisticsData } from "./types.js";

type Unit = "ml" | "count" | "time";
interface Metric {
  id: string;
  label: string;
  unit: Unit;
  icon: string;
  parts: [string, string, string][]; // [bucket key, name, colour]
}

export const METRICS: Metric[] = [
  { id: "milk", label: "Milk", unit: "ml", icon: ICON.bottle, parts: [["milk_ml", "Milk", C.bottle]] },
  { id: "sleep", label: "Sleep", unit: "time", icon: ICON.sleep, parts: [["night_sleep_min", "Night", C.night], ["day_sleep_min", "Naps", C.sleep]] },
  { id: "feeds", label: "Feeds", unit: "count", icon: mdiCounter, parts: [["feeds", "Feeds", C.bottle]] },
  { id: "wet", label: "Wet", unit: "count", icon: ICON.wet, parts: [["wet", "Wet", C.wet]] },
  { id: "poopy", label: "Poopy", unit: "count", icon: ICON.poopy, parts: [["poopy", "Poopy", C.poopy]] },
  { id: "diapers", label: "Diapers", unit: "count", icon: ICON.diaper, parts: [["diapers", "Diapers", C.diapers]] },
];
const BY_ID: Record<string, Metric> = Object.fromEntries(METRICS.map((m) => [m.id, m]));
const UNIT_NAME: Record<Unit, string> = { ml: "mL", count: "count", time: "time" };
const PERIODS: [string, string][] = [
  ["day", "Day"],
  ["week", "Week"],
  ["month", "Month"],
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
    const chips = METRICS.map((m) => {
      const on = STATE.metrics.includes(m.id);
      return html`<button class="chip${on ? " on" : ""}" data-v=${m.id} aria-pressed=${String(on)}
        title=${m.unit === unit ? `${m.label} (${UNIT_NAME[m.unit]})` : `Switch to ${m.label} (${UNIT_NAME[m.unit]})`}
        @click=${() => this._metric(m.id)}>${icon(m.icon)}${m.label}</button>`;
    });
    const seg = (items: [string, string][], cur: string, pick: (v: string) => void) =>
      html`<div class="seg">${items.map(([v, l]) => html`<button data-v=${v} class=${v === cur ? "on" : ""} aria-pressed=${String(v === cur)} @click=${() => pick(v)}>${l}</button>`)}</div>`;

    let body: TemplateResult;
    if (this._error) body = html`<div class="card empty">Couldn't load: ${this._error}</div>`;
    else if (!this._data) body = html`<div class="card empty">${spinner()}</div>`;
    else if (!all.length) body = html`<div class="card empty">Nothing logged yet.</div>`;
    else {
      if (!all.some((b) => b.start === this._sel)) this._sel = all[all.length - 1].start;
      const sel = all.find((b) => b.start === this._sel)!;
      body = html`<div class="card">
          ${this._headline(sel, all)}
          ${this._chart(all)}
          <div class="range"><span class="plabel" id="range"></span>
            <ha-button class="btn latest" appearance="outlined" hidden @click=${() => this._latest()}>Latest</ha-button></div>
        </div>
        <div id="detail" class="card detail">${this._detail(sel)}</div>`;
    }
    this.toggleAttribute("large-text", largeText(this.ctx));
    return html`<div class="stats">
      <div class="bar">
        ${seg(PERIODS, STATE.period, (v) => this._period(v))}
        ${daily ? nothing : seg([["avg", "Per day"], ["total", "Total"]], STATE.mode, (v) => this._mode(v))}
      </div>
      <div class="chips" role="group" aria-label="Show">${chips}</div>
      ${body}
    </div>`;
  }

  /** A bucket's value of a metric, as the chart shows it. */
  _sum(b: Bucket, m: Metric): number | null {
    return this._values(b, m)?.reduce((s, p) => s + p.value, 0) ?? null;
  }

  /** The average over the complete periods loaded. */
  _average(all: Bucket[], m: Metric): number | null {
    const full = all.filter((b) => !isPartial(b)).map((b) => this._sum(b, m)).filter((v) => v != null);
    return full.length > 1 ? full.reduce((s, v) => s + v, 0) / full.length : null;
  }

  /** The chosen bar: its dates, its value(s) large, and the average of the one metric shown. */
  _headline(b: Bucket, all: Bucket[]): TemplateResult {
    const metrics = STATE.metrics.map((id) => BY_ID[id]);
    const one = metrics.length === 1 ? metrics[0] : null;
    const avg = one ? this._average(all, one) : null;
    const big = (m: Metric) =>
      this._fmt(this._sum(b, m), m.unit).split(/(?<=\d)(?=[a-zA-Z])| (?=mL)/).flatMap((part) => {
        const [, unit, rest] = /^([a-zA-Z]*)(.*)$/.exec(part)!;
        return html`${unit ? html`${unit === "mL" ? " " : ""}<small>${unit}</small>` : nothing}${rest}`;
      });
    const per = STATE.period !== "day" && STATE.mode === "avg" ? "per logged day" : "";
    const parts = metrics.flatMap((m) => m.parts);
    return html`<div class="headline">
      <div>
        <div class="dtitle">${this._range(b)}</div>
        <div class="bigs">${metrics.map((m) => html`<div class="big" data-m=${m.id}>${big(m)}${one ? nothing : html` <small>${m.label.toLowerCase()}</small>`}</div>`)}</div>
        <div class="dsub">${[per, this._partialNote(b)].filter(Boolean).join(". ").replace(/^p/, "P")}</div>
      </div>
      ${this._loading ? spinner() : nothing}
      ${avg != null ? html`<div class="avgbox"><small>average</small><b>${this._fmt(avg, one!.unit)}</b></div>` : nothing}
    </div>
    ${parts.length > 1 ? legend(parts.map(([, name, color]) => [name, color])) : nothing}`;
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

  _chart(page: Bucket[]): TemplateResult {
    const unit = this._unit;
    const metrics = STATE.metrics.map((id) => BY_ID[id]);
    const view = Math.max(Math.min(this._width || this.clientWidth || 600, 900), 300) - 26; // the card (at most 900 px, see .stats) without its padding and border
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
    const avg = metrics.length === 1 ? this._average(page, metrics[0]) : null;
    // Hours in whole steps, at most six of them.
    const step = [60, 120, 180, 240, 360, 480, 720].find((s) => max <= s * 6) ?? Math.ceil(max / 6 / 1440) * 1440;
    if (unit === "time") max = Math.max(1, Math.ceil(max / step)) * step;
    else max = niceMax(unit === "count" ? Math.max(max, 4) : max);
    const y = (v: number) => T + plotH - (v / max) * plotH;
    const gw = Math.min(slot * 0.74, 22 * metrics.length + 10);
    const bw = gw / metrics.length;
    const every = Math.max(1, Math.ceil(46 / slot));
    const ticks = unit === "time" ? max / step : ([4, 5, 3, 2, 6].find((t) => Number.isInteger(max / t)) ?? 4);

    // The y axis stays put; the bars scroll.
    const axis: SVGTemplateResult[] = [];
    for (let k = 0; k <= ticks; k++) {
      const v = (max / ticks) * k;
      axis.push(svg`<text x=${L - 6} y=${y(v) + 4} class="ylab">${this._fmt(v, unit, true)}</text>`);
    }
    const parts: SVGTemplateResult[] = [];
    for (let k = 0; k <= ticks; k++) {
      const yy = y((max / ticks) * k);
      parts.push(svg`<line x1="0" x2=${W} y1=${yy} y2=${yy} class="grid"/>`);
    }
    page.forEach((b, i) => {
      const x0 = pad + slot * i + (slot - gw) / 2;
      const cls = b.start === this._sel ? "bar on" : isPartial(b) ? "bar part" : "bar";
      rows[i].forEach((ps, j) => {
        if (!ps) return;
        const x = x0 + bw * j + (metrics.length > 1 ? 0.5 : 0);
        const w = Math.max(bw - (metrics.length > 1 ? 1 : 0), 1.5);
        let acc = 0;
        const shown = ps.filter((p) => p.value > 0);
        shown.forEach((p, k) => {
          const y0 = y(acc), y1 = y(acc + p.value);
          const r = k === shown.length - 1 ? Math.min(4, w / 2, y0 - y1) : 0;
          const d = `M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 + r} V${y0} Z`;
          parts.push(svg`<path d=${d} fill=${p.color} class=${cls}/>`);
          acc += p.value;
        });
      });
      const firstOfMonth = STATE.period === "day" && dayOfMonth(b.start) === 1;
      if (i % every === 0 || firstOfMonth) parts.push(svg`<text x=${pad + slot * i + slot / 2} y=${H - 7} class="xlab ${b.start === this._sel ? "on" : ""}">${this._xlabel(b, i)}</text>`);
    });
    if (avg) {
      parts.push(svg`<line x1="0" x2=${W} y1=${y(avg)} y2=${y(avg)} class="avg"/>`);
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

  /** Everything about the chosen bar, whatever the chart shows. */
  _detail(b: Bucket): TemplateResult {
    if (!b.logged_days) return html`<div class="empty">Nothing logged.</div>`;
    const daily = STATE.period === "day";
    const avg = !daily && STATE.mode === "avg";
    const per = (v: number, unit: Unit) => this._fmt(v / b.logged_days, unit);
    // As the chart shows it; the other one (total / per day) in the small print.
    const main = (v: number, unit: Unit) => (avg ? per(v, unit) : this._fmt(v, unit));
    const other = (v: number, unit: Unit) => (daily ? "" : avg ? `${this._fmt(v, unit)} in total` : `${per(v, unit)} a day`);
    const row = (id: string, tint: Tint, path: string, label: string, value: string, subs: string[]) =>
      html`<div class="dv" data-m=${id}>${dot(tint, path)}<div class="dl"><b>${label}</b>${subs.filter(Boolean).map((x) => html`<small>${x}</small>`)}</div>
        <strong class="dn">${value}</strong></div>`;
    return html`
      ${daily ? nothing : html`<div class="dsub">${b.logged_days} of ${b.days} days logged</div>`}
      ${row("milk", "feed", ICON.bottle, "Milk", main(b.milk_ml, "ml"), [other(b.milk_ml, "ml")])}
      ${row("feeds", "feed", mdiCounter, "Feeds", main(b.feeds, "count"), [`${main(b.bottles, "count")} ${main(b.bottles, "count") === "1" ? "bottle" : "bottles"}, ${main(b.breast_feeds, "count")} breast`, other(b.feeds, "count")])}
      ${row("sleep", "sleep", ICON.sleep, "Sleep", main(b.sleep_min, "time"), [
        `night ${main(b.night_sleep_min, "time")}`, `naps ${main(b.day_sleep_min, "time")}, longest ${hm(b.longest_sleep_min)}`, other(b.sleep_min, "time")])}
      ${row("diapers", "wet", ICON.diaper, "Diapers", main(b.diapers, "count"), [
        `${main(b.wet, "count")} wet, ${main(b.poopy, "count")} poopy`, other(b.diapers, "count")])}
      ${daily ? html`<button class="open-day" @click=${() => this.ctx!.open("day", b.start)}>Open this day${icon(mdiChevronRight)}</button>` : nothing}`;
  }

  static styles = [
    baseStyles,
    css`
      .stats {
        max-width: 900px;
        margin: 0 auto;
      }
      .bar {
        display: flex;
        flex-wrap: wrap;
        gap: 8px 12px;
        margin-bottom: 12px;
      }
      .seg {
        flex: 1;
        display: flex;
        min-width: 220px;
        max-width: 420px;
        padding: 4px;
        border: 1px solid var(--divider-color);
        border-radius: 12px;
        background: var(--card-background-color);
      }
      .seg button {
        flex: 1;
        min-height: 36px;
        padding: 0 10px;
        border: 0;
        border-radius: 9px;
        background: none;
        color: var(--secondary-text-color);
        font: inherit;
        font-size: var(--f2);
        cursor: pointer;
      }
      .seg button.on {
        background: color-mix(in srgb, var(--primary-color) 16%, var(--card-background-color));
        color: var(--primary-text-color);
        font-weight: 500;
      }
      .chips {
        margin-bottom: 12px;
      }
      .card {
        padding: 12px;
        margin-bottom: 8px;
      }
      .headline {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 10px;
      }
      .dtitle,
      .avgbox small {
        font-size: var(--f1);
        color: var(--secondary-text-color);
      }
      .bigs {
        display: flex;
        flex-wrap: wrap;
        column-gap: 16px;
      }
      .big {
        font-size: 28px;
        font-weight: 700;
        line-height: 1.2;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .big small {
        font-size: 0.55em;
        margin-left: 1px;
      }
      .avgbox {
        flex: none;
        text-align: right;
      }
      .avgbox b {
        display: block;
        margin-top: 4px;
        font-size: var(--f2);
        font-weight: 500;
      }
      .legend {
        margin-bottom: 8px;
      }
      .ylab,
      .xlab {
        font-size: calc(var(--f1) - 1px);
      }
      .xlab.on {
        fill: var(--primary-text-color);
        font-weight: 700;
      }
      .hit {
        fill: transparent;
        cursor: pointer;
      }
      path.bar {
        opacity: 0.55;
      }
      path.bar.part {
        opacity: 0.3;
      }
      path.bar.on {
        opacity: 1;
      }
      .empty {
        padding: 40px 0;
        text-align: center;
      }
      .detail {
        padding: 4px 12px 0;
      }
      .dsub {
        color: var(--secondary-text-color);
        font-size: var(--f1);
      }
      .detail > .dsub {
        padding: 8px 0 4px;
      }
      .dv {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 52px;
        padding: 6px 0;
      }
      .dl {
        flex: 1;
        min-width: 0;
      }
      .dl b {
        display: block;
        font-size: calc(var(--f2) + 1px);
        font-weight: 400;
      }
      .dl small {
        display: block;
        font-size: var(--f1);
        line-height: 1.35;
        color: var(--secondary-text-color);
      }
      .dn {
        font-size: calc(var(--f3) + 1px);
        font-weight: 700;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .open-day {
        display: flex;
        align-items: center;
        justify-content: space-between;
        width: calc(100% + 24px);
        min-height: 48px;
        margin: 4px -12px 0;
        padding: 0 12px;
        border: 0;
        border-top: 1px solid var(--divider-color);
        border-radius: 0 0 var(--ha-card-border-radius, 12px) var(--ha-card-border-radius, 12px);
        background: none;
        color: var(--primary-color);
        font: inherit;
        font-size: var(--f2);
        font-weight: 500;
        cursor: pointer;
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
        font-size: var(--f1);
        color: var(--secondary-text-color);
        text-align: center;
      }
      .latest[hidden] {
        display: none;
      }
      /* The Large text setting (phones). */
      @media (max-width: 870px) {
        :host([large-text]) .big {
          font-size: 38px;
        }
        .seg {
          max-width: none;
        }
      }
    `,
  ];
}

if (!customElements.get("junior-statistics-tab")) customElements.define("junior-statistics-tab", StatisticsTab);
