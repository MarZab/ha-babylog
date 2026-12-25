// Rhythm tab: one row per day, newest first, a card per week. Each row is a 24 h strip (sleeps as bars
// with the feeds as dots on them, diapers as smaller dots below) with the day's totals and journal.
// Scrolling down loads older days (`babylog/days` pages); a tap on a row opens its Day tab.
//
// The strips use percentage coordinates (not a scaled viewBox) so they keep a fixed height on any
// width and markers stay round.

import { mdiCounter } from "@mdi/js";
import { css, html, nothing, svg, type SVGTemplateResult, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";

import { addDays, clock, isoWeek, weekday } from "../kit/dates.js";
import "../kit/ha/button.js";
import { baseStyles, C, day, errMsg, FEED_LABEL, hm, ICON, icon, JuniorTab, largeText, legend, nowMinutes, pad, spinner, today } from "./common.js";
import type { DayStats, DaysPage } from "./types.js";

const PAGE = 14;
export const pct = (min: number): string => `${((Math.min(Math.max(min, 0), 1440) / 1440) * 100).toFixed(3)}%`;
export const width = (a: number, b: number): string => `${(((Math.min(b, 1440) - Math.max(a, 0)) / 1440) * 100).toFixed(3)}%`;
const toMin = (t: string): number => {
  const [a, b] = t.split(":").map(Number);
  return a * 60 + b;
};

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
    const weeks = new Map<string, DayStats[]>(); // by their Monday
    for (const d of days) {
      const monday = addDays(d.date, -weekday(d.date));
      weeks.set(monday, [...(weeks.get(monday) ?? []), d]);
    }
    this.toggleAttribute("large-text", largeText(this.ctx));
    return html`<div class="rhythm">
      ${legend([
        ["Night sleep", C.night],
        ["Nap", C.sleep],
        ["Feed", C.bottle],
        ["Wet", C.wet],
        ["Poopy", C.poopy],
      ])}
      ${repeat(weeks, ([monday]) => monday, ([monday, ds]) => this._week(monday, ds))}
      <div id="foot" class="foot">${this._footer()}</div>
      <div id="sentinel"></div>
    </div>`;
  }

  _week(monday: string, days: DayStats[]): TemplateResult {
    const lang = this.ctx!.lang;
    const f: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
    const hours = [0, 6, 12, 18, 24].map(
      (h) => html`<span style="left:${pct(h * 60)}" class=${h === 0 ? "first" : h === 24 ? "last" : ""}>${pad(h % 24)}</span>`,
    );
    return html`<section>
      <h2 class="week">Week ${isoWeek(monday)}<small>${day(monday, lang, f)} – ${day(addDays(monday, 6), lang, f)}</small></h2>
      <div class="card">
        <div class="axis grid-row"><div class="hours">${hours}</div></div>
        ${repeat(days, (d) => d.date, (d) => this._row(d))}
      </div>
    </section>`;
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
    // From the top of a 44 px strip: sleeps with the feeds on them, then diapers.
    const lane = { y: 6, h: 16, diaper: 34 };
    const parts: SVGTemplateResult[] = [
      svg`<rect x="0" y="0" width=${pct(ne)} height="100%" class="nightbg"/>`,
      svg`<rect x=${pct(ns)} y="0" width=${width(ns, 1440)} height="100%" class="nightbg"/>`,
    ];
    const now = nowMinutes();
    const sleeps: SVGTemplateResult[] = [], feeds: SVGTemplateResult[] = [];
    for (const sg of d.segments ?? []) {
      const tip = `${sg.kind === "sleep" ? "Sleep" : (FEED_LABEL[sg.type ?? ""] ?? "Feed")} ${clock(sg.start)}–${sg.active ? "now" : clock(sg.end)} (${hm(sg.end - sg.start)})${sg.amount_ml ? `, ${sg.amount_ml} mL` : ""}`;
      const end = sg.active && isToday ? Math.max(now, sg.start) : sg.end;
      if (sg.kind === "sleep") {
        // Night parts (before the night's end, after its start) darker than naps.
        sleeps.push(svg`<g class=${sg.active ? "active" : ""}><title>${tip}</title>${sleepParts(sg.start, end, ns, ne).map(
          ([a, b, night]) => svg`<rect x=${pct(a)} y=${lane.y} height=${lane.h} width=${width(a, b)} rx="6" fill=${night ? C.night : C.sleep}/>`,
        )}</g>`);
      } else {
        // Every feed in the bottle colour; a breast feed carries its side (L, R, B).
        const letter = SIDE[sg.type ?? ""];
        feeds.push(svg`<svg x=${pct(sg.start)} y=${lane.y + lane.h / 2} width="1" height="1" overflow="visible" class="feed">
          <circle r=${letter ? 7 : 5.5} fill=${C.bottle}/>${letter ? svg`<text y="3.2" class="side">${letter}</text>` : nothing}<title>${tip}</title></svg>`);
      }
    }
    parts.push(...sleeps, ...feeds); // feeds on top of sleep
    for (const e of d.events ?? []) {
      if (e.kind !== "diaper") continue;
      const tip = `Diaper ${clock(e.minute)}: ${[e.wet && "wet", e.pooped && "poopy"].filter(Boolean).join(" + ") || "dry"}`;
      const rr = 4.5;
      // A circle: wet, poopy, or both as half and half (wet left, poopy right).
      const dot =
        e.wet && e.pooped
          ? svg`<path d="M0,${-rr} A${rr},${rr} 0 0 0 0,${rr} Z" fill=${C.wet}/><path d="M0,${-rr} A${rr},${rr} 0 0 1 0,${rr} Z" fill=${C.poopy}/>`
          : svg`<circle r=${rr} fill=${e.pooped ? C.poopy : e.wet ? C.wet : "var(--secondary-text-color)"}/>`;
      parts.push(svg`<svg x=${pct(e.minute)} y=${lane.diaper} width="1" height="1" overflow="visible" class="diaper">${dot}<title>${tip}</title></svg>`);
    }
    if (isToday) {
      const x = pct(now);
      parts.push(svg`<line x1=${x} x2=${x} y1="0" y2="100%" class="now"/>`);
    }
    return parts;
  }

  _row(d: DayStats): TemplateResult {
    const isToday = d.date === today();
    const { main, sub } = this._label(d.date);
    const total = (tint: string, path: string, what: string, v: string | number, cls = "") =>
      html`<span class="t-${tint} ${cls}${v ? "" : " zero"}" title=${what}>${icon(path)}${v}</span>`;
    const photos = (d.events ?? []).filter((e) => e.kind === "photo").length;
    const notes = (d.events ?? []).filter((e) => e.kind === "comment" && e.comment).sort((a, b) => a.minute - b.minute);
    const notesText = notes.map((e) => `${clock(e.minute)} ${e.comment}`).join("\n");
    const open = () => this.ctx!.open("day", d.date);
    return html`<div class="row grid-row${isToday ? " today" : ""}" data-date=${d.date}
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
        ${total("feed", ICON.bottle, "Milk", d.milk_ml ? `${Math.round(d.milk_ml)} mL` : 0)}
        ${total("feed", mdiCounter, "Feeds", d.feeds ?? 0, "feeds")}
        ${total("sleep", ICON.sleep, "Sleep", d.sleep_min ? hm(d.sleep_min) : 0)}
        ${total("wet", ICON.wet, "Wet diapers", d.wet)}
        ${total("poopy", ICON.poopy, "Poopy diapers", d.poopy)}
      </div>
      ${notes.length || photos
        ? html`<div class="notes" title=${notesText}>${icon(notes.length ? ICON.comment : ICON.photo)}
            <span>${[...notes.map((e) => e.comment), photos ? `${photos} photo${photos === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ")}</span></div>`
        : nothing}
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
      .legend {
        justify-content: flex-end;
      }
      .week {
        display: flex;
        align-items: baseline;
        gap: 10px;
        padding: 4px 12px 8px;
      }
      .week small {
        font-size: var(--f1);
        font-weight: 400;
        color: var(--secondary-text-color);
      }
      section {
        margin-bottom: 16px;
      }
      .card {
        padding: 8px 16px 4px;
      }
      /* Wide: date, strip, totals and notes side by side. */
      .grid-row {
        display: grid;
        grid-template-columns: 84px minmax(0, 1fr) 330px minmax(120px, 20%);
        align-items: center;
        column-gap: 16px;
      }
      .hours {
        grid-column: 2;
        position: relative;
        height: calc(var(--f1) + 4px);
      }
      .hours span {
        position: absolute;
        transform: translateX(-50%);
        font-size: calc(var(--f1) - 1px);
        color: var(--secondary-text-color);
      }
      .hours span.first {
        transform: none;
      }
      .hours span.last {
        transform: translateX(-100%);
      }
      .row {
        padding: 8px 0;
        cursor: pointer;
        outline: none;
      }
      .row + .row {
        border-top: 1px solid var(--divider-color);
      }
      @media (hover: hover) {
        .row:hover .date b {
          color: var(--primary-color);
        }
      }
      .row:focus-visible {
        box-shadow: 0 0 0 2px var(--primary-color);
        border-radius: 4px;
      }
      .date {
        display: flex;
        flex-direction: column;
        line-height: 1.25;
      }
      .date b {
        font-size: var(--f2);
        font-weight: 500;
      }
      .date span {
        color: var(--secondary-text-color);
        font-size: var(--f1);
      }
      .today .date b {
        color: var(--primary-color);
      }
      .strip {
        width: 100%;
        height: 44px;
        display: block;
        overflow: visible;
      }
      .feed circle {
        stroke: var(--card-background-color);
        stroke-width: 1.5;
      }
      .side {
        font-size: 9px;
        font-weight: 700;
        fill: #fff;
        text-anchor: middle;
        pointer-events: none;
      }
      g.active rect {
        opacity: 0.75;
      }
      .tot {
        display: grid;
        grid-template-columns: 80px 46px 88px 40px 40px;
        gap: 9px;
        font-size: calc(var(--f2) - 1px);
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .tot > span {
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .tot .icon {
        width: 19px;
        height: 19px;
        color: var(--tint-text);
      }
      .tot .zero {
        color: var(--secondary-text-color);
        font-weight: 400;
      }
      .notes {
        display: flex;
        gap: 6px;
        font-size: var(--f1);
        line-height: 1.35;
        color: var(--secondary-text-color);
      }
      .notes .icon {
        width: 18px;
        height: 18px;
      }
      .notes span {
        overflow: hidden;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow-wrap: anywhere;
      }
      .foot {
        text-align: center;
        color: var(--secondary-text-color);
        font-size: var(--f1);
        padding: 4px 0 6px;
        min-height: 20px;
      }
      #sentinel {
        height: 1px;
      }
      @container (max-width: 860px) {
        .legend,
        .tot .feeds {
          display: none;
        }
        .card {
          padding: 8px 12px 2px;
        }
        .grid-row {
          grid-template-columns: minmax(0, 1fr);
          row-gap: 7px;
        }
        .hours {
          grid-column: 1;
        }
        .row {
          padding: 9px 0 12px;
        }
        .row .date {
          flex-direction: row;
          justify-content: space-between;
          align-items: baseline;
        }
        .tot {
          display: flex;
          justify-content: space-between;
          gap: 6px;
          max-width: 480px;
        }
      }
    `,
  ];
}

if (!customElements.get("junior-rhythm-tab")) customElements.define("junior-rhythm-tab", RhythmTab);
