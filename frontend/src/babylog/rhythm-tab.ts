// Rhythm tab: one row per day, newest first, in weeks. Each row is a 24 h strip: sleep (night
// sleep darker than naps) and feeds in one lane at the same height (feeds on top; breast feeds
// marked L, R or B), diapers as circles above it (wet, poopy, or half and half), with the day's
// totals and journal. Scrolling down loads older days (`babylog/days` pages) until the start of
// the log; clicking a row opens that day's Day tab.
//
// The strips use percentage coordinates (not a scaled viewBox) so they keep a fixed height on any
// width and markers stay round.

import { css, html, nothing, svg, type SVGTemplateResult, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";

import { addDays, clock, isoWeek, weekday } from "../kit/dates.js";
import "../kit/ha/button.js";
import { baseStyles, C, day, errMsg, FEED_LABEL, hm, JuniorTab, legend, nowMinutes, pad, spinner, today } from "./common.js";
import type { DayStats, DaysPage } from "./types.js";

const PAGE = 14;
export const pct = (min: number): string => `${((Math.min(Math.max(min, 0), 1440) / 1440) * 100).toFixed(3)}%`;
export const width = (a: number, b: number): string => `${(((Math.min(b, 1440) - Math.max(a, 0)) / 1440) * 100).toFixed(3)}%`;
/** Minutes as "h:mm" (the totals' sleep). */
export const hmm = (min: number | null | undefined): string => {
  const m = Math.round(min ?? 0);
  return `${Math.floor(m / 60)}:${pad(m % 60)}`;
};
const toMin = (t: string): number => {
  const [a, b] = t.split(":").map(Number);
  return a * 60 + b;
};

// Strip lanes (px from the top of a 44 px strip): diapers on top, then sleep and feeds sharing one.
const LANE = { diaper: [0, 9], main: [13, 41] } as const;
const SIDE: Record<string, string> = { left: "L", right: "R", breast: "B" };

/** Splits a sleep (minutes) at the night's end and start: [from, to, night?] parts. */
export function sleepParts(start: number, end: number, nightStart: number, nightEnd: number): [number, number, boolean][] {
  const cuts = [start, ...[nightEnd, nightStart].filter((m) => m > start && m < end).sort((a, b) => a - b), end];
  const parts: [number, number, boolean][] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const mid = (cuts[i] + cuts[i + 1]) / 2;
    parts.push([cuts[i], cuts[i + 1], mid < nightEnd || mid >= nightStart]);
  }
  return parts;
}

export class RhythmTab extends JuniorTab {
  _days = new Map<string, DayStats>(); // date -> day, all loaded pages
  _next: string | null | undefined = undefined; // cursor for older days; null at the start of the log
  _loading = false;
  _error: string | null = null;
  _message: string | null = "Loading…"; // instead of the list (loading, couldn't load)
  _night = { start: "19:00", end: "07:00" };
  _firstDay: string | null = null;
  _token: object = {};
  _tick?: ReturnType<typeof setInterval>;
  _observer: IntersectionObserver | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    // Keep the "now" line moving while the tab is shown.
    this._tick = setInterval(() => this.requestUpdate(), 60_000);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    clearInterval(this._tick);
    this._observer?.disconnect();
    this._observer = null;
  }

  // MARK: data

  async load(): Promise<void> {
    const token = (this._token = {});
    this._days = new Map();
    this._next = undefined;
    this._loading = false;
    this._error = null;
    this._message = "Loading…";
    this.requestUpdate();
    try {
      const page = await this.ctx!.ws<DaysPage>("babylog/days", { limit: PAGE });
      if (token !== this._token) return;
      this._apply(page, true);
      this._message = this._days.size ? null : "Nothing logged yet: sync from the Junior app first.";
    } catch (err) {
      if (token !== this._token) return;
      this._message = `Couldn't load: ${errMsg(err)}`;
    }
    this.requestUpdate();
  }

  /** The app synced: reload the newest page, keep older pages and the scroll. */
  async refresh(): Promise<void> {
    if (!this._days.size) return this.load();
    const token = this._token;
    try {
      const page = await this.ctx!.ws<DaysPage>("babylog/days", { limit: PAGE });
      if (token !== this._token) return;
      this._apply(page, false);
      this.requestUpdate();
    } catch {
      // Keep what is shown; the next sync tries again.
    }
  }

  async _more(): Promise<void> {
    if (this._loading || !this._next) return;
    const token = this._token;
    this._loading = true;
    this.requestUpdate();
    try {
      const page = await this.ctx!.ws<DaysPage>("babylog/days", { limit: PAGE, before: this._next });
      if (token !== this._token) return;
      this._apply(page, true);
      this._error = null;
    } catch (err) {
      if (token !== this._token) return;
      this._error = errMsg(err);
    } finally {
      if (token === this._token) {
        this._loading = false;
        this.requestUpdate();
      }
    }
  }

  /** Merge a page; `older` pages move the cursor, a refreshed first page only shortens it. */
  _apply(page: DaysPage, older: boolean): void {
    this._night = page.night ?? this._night;
    this._firstDay = page.first_day ?? null;
    for (const d of page.days) this._days.set(d.date, d);
    if (older || this._next === undefined) this._next = page.next;
    else if (this._next && page.next && page.next < this._next) this._next = page.next;
  }

  // MARK: render

  protected updated(): void {
    this._watch();
  }

  /** (Re)observe the sentinel: observe() reports the current state, so a still-visible sentinel
   * after a page loads asks for the next one. */
  _watch(): void {
    this._observer?.disconnect();
    const sentinel = this.shadowRoot?.getElementById("sentinel");
    if (!sentinel || !this._next || this._error || this._loading) return;
    this._observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void this._more();
      },
      { rootMargin: "0px 0px 600px 0px" },
    );
    this._observer.observe(sentinel);
  }

  render() {
    if (!this.ctx) return nothing;
    if (this._message) return html`<div class="card msg">${this._message}</div>`;
    const days = [...this._days.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
    const hours = [0, 3, 6, 9, 12, 15, 18, 21, 24].map(
      (h) => html`<span style="left:${pct(h * 60)}" class=${h === 0 ? "first" : h === 24 ? "last" : ""}>${pad(h % 24)}</span>`,
    );
    return html`<div class="card rhythm">
      <div class="top">
        ${legend([
          ["Night sleep", C.night],
          ["Nap", C.sleep],
          ["Feed", C.bottle],
          ["Wet", C.wet],
          ["Poopy", C.poopy],
        ])}
      </div>
      <div class="axis grid-row">
        <div class="date"></div>
        <div class="hours">${hours}</div>
        <div class="tot head-tot">
          <span title="Milk">mL</span><span title="Sleep">Sleep</span><span title="Feeds">Feeds</span><span title="Wet diapers">Wet</span><span title="Poopy diapers">Poopy</span>
        </div>
        <div class="notes head-notes">Journal</div>
      </div>
      <div id="rows">${repeat(days, (d) => d.date, (d) => this._row(d))}</div>
      <div id="foot" class="foot">${this._footer()}</div>
      <div id="sentinel"></div>
    </div>`;
  }

  _label(date: string): { main: string; sub: string } {
    const now = today();
    const lang = this.ctx!.lang;
    const main = date === now ? "Today" : date === addDays(now, -1) ? "Yesterday" : day(date, lang, { weekday: "short" });
    const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
    if (date.slice(0, 4) !== now.slice(0, 4)) opts.year = "numeric";
    return { main, sub: day(date, lang, opts) };
  }

  _strip(d: DayStats, isToday: boolean): SVGTemplateResult[] {
    const ns = toMin(this._night.start), ne = toMin(this._night.end);
    const [la, lb] = LANE.main;
    const parts: SVGTemplateResult[] = [
      svg`<rect x="0" y="0" width=${pct(ne)} height="100%" class="nightbg"/>`,
      svg`<rect x=${pct(ns)} y="0" width=${width(ns, 1440)} height="100%" class="nightbg"/>`,
      svg`<rect x="0" y=${la} height=${lb - la} width="100%" rx="1" class="lanebg"/>`,
    ];
    for (let h = 3; h < 24; h += 3)
      parts.push(svg`<line x1=${pct(h * 60)} x2=${pct(h * 60)} y1="0" y2="100%" class="tick${h % 6 ? "" : " major"}"/>`);
    const now = nowMinutes();
    const sleeps: SVGTemplateResult[] = [], feeds: SVGTemplateResult[] = [];
    for (const sg of d.segments ?? []) {
      const tip = `${sg.kind === "sleep" ? "Sleep" : (FEED_LABEL[sg.type ?? ""] ?? "Feed")} ${clock(sg.start)}–${sg.active ? "now" : clock(sg.end)} (${hm(sg.end - sg.start)})${sg.amount_ml ? `, ${sg.amount_ml} mL` : ""}`;
      const end = sg.active && isToday ? Math.max(now, sg.start) : sg.end;
      if (sg.kind === "sleep") {
        // Night parts (before the night's end, after its start) darker than naps.
        sleeps.push(svg`<g class=${sg.active ? "active" : ""}><title>${tip}</title>${sleepParts(sg.start, end, ns, ne).map(
          ([a, b, night]) => svg`<rect x=${pct(a)} y=${la} height=${lb - la} width=${width(a, b)} rx="1" fill=${night ? C.night : C.sleep}/>`,
        )}</g>`);
      } else {
        // Every feed in the bottle colour; a breast feed carries its side (L, R, B).
        const letter = SIDE[sg.type ?? ""];
        feeds.push(svg`<svg x=${pct(sg.start)} y=${la} height=${lb - la} width=${width(sg.start, end)} overflow="visible">
          <rect width="100%" height="100%" rx="1" fill=${C.bottle}/><rect width=${letter ? 11 : 4} height="100%" rx="1" fill=${C.bottle}/>
          ${letter ? svg`<text x="5.5" y=${(lb - la) / 2 + 4} class="side">${letter}</text>` : nothing}<title>${tip}</title></svg>`);
      }
    }
    parts.push(...sleeps, ...feeds); // feeds on top of sleep
    for (const e of d.events ?? []) {
      if (e.kind !== "diaper") continue;
      const tip = `Diaper ${clock(e.minute)}: ${[e.wet && "wet", e.pooped && "poopy"].filter(Boolean).join(" + ") || "dry"}`;
      const [a, b] = LANE.diaper;
      const rr = 4;
      // A circle: wet, poopy, or both as half and half (wet left, poopy right).
      const dot =
        e.wet && e.pooped
          ? svg`<path d="M0,${-rr} A${rr},${rr} 0 0 0 0,${rr} Z" fill=${C.wet}/><path d="M0,${-rr} A${rr},${rr} 0 0 1 0,${rr} Z" fill=${C.poopy}/>`
          : svg`<circle r=${rr} fill=${e.pooped ? C.poopy : e.wet ? C.wet : "var(--secondary-text-color)"}/>`;
      parts.push(svg`<svg x=${pct(e.minute)} y=${(a + b) / 2} width="1" height="1" overflow="visible" class="diaper">${dot}<title>${tip}</title></svg>`);
    }
    if (isToday) {
      const x = pct(now);
      parts.push(svg`<rect x=${x} y="0" width=${width(now, 1440)} height="100%" class="future"/>`);
      parts.push(svg`<line x1=${x} x2=${x} y1="0" y2="100%" class="now"/>`);
    }
    return parts;
  }

  _row(d: DayStats): TemplateResult {
    const isToday = d.date === today();
    const { main, sub } = this._label(d.date);
    const lang = this.ctx!.lang;
    const zero = html`<span class="zero">0</span>`;
    const n = (v: number | undefined) => (v ? v : zero);
    const photos = (d.events ?? []).filter((e) => e.kind === "photo").length;
    const notes = (d.events ?? []).filter((e) => e.kind === "comment" && e.comment).sort((a, b) => a.minute - b.minute);
    const notesText = notes.map((e) => `${clock(e.minute)} ${e.comment}`).join("\n");
    // A week starts above its Sunday (newest first), and above today.
    const weekTop = weekday(d.date) === 6 || isToday;
    const monday = addDays(d.date, -weekday(d.date));
    const f: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
    const weekLabel = `Week ${isoWeek(d.date)} · ${day(monday, lang, f)} – ${day(addDays(monday, 6), lang, f)}`;
    const open = () => this.ctx!.open("day", d.date);
    return html`<div class="row grid-row${isToday ? " today" : ""}${weekTop ? " weektop" : ""}" data-week=${weekLabel} data-date=${d.date}
      role="link" tabindex="0" title="Open ${main} ${sub}" @click=${open}
      @keydown=${(ev: KeyboardEvent) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          open();
        }
      }}>
      <div class="date"><b>${main}</b><span>${sub}</span></div>
      <svg class="strip" preserveAspectRatio="none">${this._strip(d, isToday)}</svg>
      <div class="tot">
        <span title="Milk"><i style="background:${C.bottle}"></i>${d.milk_ml ? Math.round(d.milk_ml) : zero}<small>mL</small></span>
        <span title="Sleep"><i style="background:${C.night}"></i>${hmm(d.sleep_min)}</span>
        <span title="Feeds"><i style="background:${C.bottle}"></i>${n(d.feeds)}</span>
        <span title="Wet diapers"><i style="background:${C.wet}"></i>${n(d.wet)}</span>
        <span title="Poopy diapers"><i style="background:${C.poopy}"></i>${n(d.poopy)}</span>
      </div>
      <div class="notes${notes.length || photos ? "" : " none"}" title=${notesText}>${photos
          ? html`<em class="photos" title="${photos} photo${photos === 1 ? "" : "s"}"><svg viewBox="0 0 16 13" aria-hidden="true"><rect x="0.5" y="2" width="15" height="10.5" rx="2.5"/><rect x="5" y="0.5" width="6" height="3" rx="1"/><circle cx="8" cy="7.2" r="2.6" class="lens"/></svg>${photos}</em>`
          : nothing}${notes.map((e) => html`<span><time>${clock(e.minute)}</time> ${e.comment}</span> `)}</div>
    </div>`;
  }

  _footer(): TemplateResult | string {
    if (this._error)
      return html`Couldn't load older days: ${this._error}
        <ha-button class="btn retry" appearance="outlined" @click=${() => {
          this._error = null;
          void this._more();
        }}>Try again</ha-button>`;
    if (this._next) return this._loading ? spinner() : "";
    if (this._firstDay)
      return `The log starts on ${day(this._firstDay, this.ctx!.lang, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.`;
    return "";
  }

  static styles = [
    baseStyles,
    css`
      :host {
        container-type: inline-size;
      }
      .rhythm {
        padding: 12px 16px 8px;
      }
      .top {
        display: flex;
        justify-content: flex-end;
        margin-bottom: 6px;
      }
      .grid-row {
        display: grid;
        grid-template-columns: 84px minmax(0, 1fr) auto minmax(140px, 22%);
        align-items: center;
        column-gap: 12px;
      }
      .notes {
        font-size: 12px;
        line-height: 1.3;
        overflow: hidden;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow-wrap: anywhere;
      }
      .notes time {
        color: var(--secondary-text-color);
        font-variant-numeric: tabular-nums;
        font-size: 11px;
      }
      .notes span {
        margin-right: 8px;
      }
      .notes span::before {
        content: "";
        display: inline-block;
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #e9cf6f;
        margin-right: 5px;
        vertical-align: 1px;
      }
      .head-notes {
        color: var(--secondary-text-color);
        font-size: 12px;
        display: block;
      }
      .axis {
        position: sticky;
        top: 0;
        z-index: 2;
        background: var(--ha-card-background, var(--card-background-color, white));
        padding: 6px 0 4px;
        border-bottom: 1px solid var(--divider-color);
        margin-bottom: 4px;
      }
      .hours {
        position: relative;
        height: 16px;
      }
      .hours span {
        position: absolute;
        transform: translateX(-50%);
        font-size: 12px;
        color: var(--secondary-text-color);
      }
      .hours span.first {
        transform: none;
      }
      .hours span.last {
        transform: translateX(-100%);
      }
      .tot {
        display: grid;
        grid-template-columns: 52px 48px 40px 34px 40px;
        text-align: right;
        font-size: 13px;
        font-variant-numeric: tabular-nums;
      }
      .side {
        font-size: 10px;
        font-weight: 700;
        fill: #fff;
        text-anchor: middle;
        pointer-events: none;
      }
      .tot > span {
        display: inline-flex;
        align-items: center;
        justify-content: flex-end;
        gap: 4px;
      }
      .tot small {
        display: none;
        font-size: 11px;
        color: var(--secondary-text-color);
        margin-left: -2px;
      }
      .tot i {
        width: 8px;
        height: 8px;
        border-radius: 2px;
        display: none;
        flex: none;
      }
      .head-tot {
        color: var(--secondary-text-color);
        font-size: 12px;
      }
      .zero {
        color: var(--disabled-text-color, var(--secondary-text-color));
      }
      .row {
        padding: 5px 0;
        border-radius: 2px;
        cursor: pointer;
        outline: none;
        position: relative;
      }
      #rows .row:nth-child(even) {
        background: color-mix(in srgb, var(--secondary-background-color) 45%, transparent);
      }
      .row.weektop {
        margin-top: 26px;
      }
      .row.weektop::before {
        content: attr(data-week);
        position: absolute;
        left: 4px;
        right: 0;
        top: -22px;
        font-size: 12px;
        font-weight: 500;
        color: var(--secondary-text-color);
        border-bottom: 1px solid var(--divider-color);
        padding-bottom: 3px;
      }
      #rows .row.weektop:first-child {
        margin-top: 22px;
      }
      .row:hover,
      .row:focus-visible {
        background: var(--secondary-background-color);
      }
      .row:focus-visible {
        box-shadow: 0 0 0 2px var(--primary-color) inset;
      }
      .date {
        display: flex;
        flex-direction: column;
        line-height: 1.15;
        font-size: 13px;
        padding-left: 4px;
      }
      .date b {
        font-weight: 500;
      }
      .date span {
        color: var(--secondary-text-color);
        font-size: 12px;
      }
      .today .date b {
        color: var(--primary-color);
      }
      .notes .photos {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        vertical-align: 1px;
        margin-right: 8px;
        padding: 0 7px 0 6px;
        border-radius: 10px;
        font-style: normal;
        font-size: 11px;
        font-weight: 500;
        line-height: 16px;
        color: #fff;
        background: #6fa8dc;
      }
      .notes .photos svg {
        width: 12px;
        height: 10px;
        fill: currentColor;
      }
      .notes .photos .lens {
        fill: #6fa8dc;
      }
      .strip {
        width: 100%;
        height: 44px;
        display: block;
        overflow: visible;
      }
      .lanebg {
        fill: var(--secondary-background-color);
        opacity: 0.6;
      }
      .tick {
        stroke: var(--divider-color);
        stroke-width: 1;
        opacity: 0.55;
      }
      .tick.major {
        opacity: 1;
      }
      g.active rect {
        opacity: 0.75;
      }
      .future {
        fill: var(--card-background-color, white);
        opacity: 0.45;
      }
      .foot {
        text-align: center;
        color: var(--secondary-text-color);
        font-size: 13px;
        padding: 12px 0 6px;
        min-height: 20px;
      }
      #sentinel {
        height: 1px;
      }
      @container (max-width: 640px) {
        .rhythm {
          padding: 10px 10px 6px;
        }
        .top {
          justify-content: flex-start;
        }
        .grid-row {
          grid-template-columns: minmax(0, 1fr);
          row-gap: 3px;
        }
        .axis .date,
        .head-tot,
        .head-notes {
          display: none;
        }
        .row {
          grid-template-columns: auto minmax(0, 1fr);
          padding: 6px 2px;
        }
        .row .date {
          flex-direction: row;
          gap: 6px;
          align-items: baseline;
          padding-left: 2px;
        }
        .row .strip {
          grid-column: 1 / -1;
          grid-row: 2;
          height: 44px;
        }
        .row .tot {
          display: flex;
          justify-content: flex-end;
          gap: 9px;
          font-size: 12px;
        }
        .tot i {
          display: inline-block;
        }
        .tot small {
          display: inline;
        }
        .row .notes {
          grid-column: 1 / -1;
          grid-row: 3;
          padding-left: 2px;
        }
        .row .notes.none {
          display: none;
        }
      }
    `,
  ];
}

if (!customElements.get("junior-rhythm-tab")) customElements.define("junior-rhythm-tab", RhythmTab);
