// Day tab: one day at a glance. The rows Fed / Slept / Diaper with their buttons (<junior-stats>), the
// day's timeline (on today with the predictions to now + 16 h) and its entries (<junior-journal>).
// On top the day bar: previous / next, the date (opens a month picker), the week and Today.
// Data: babylog/day; adding and editing through <junior-entry-sheet>.

import { mdiChevronLeft, mdiChevronRight, mdiPlus } from "@mdi/js";
import { css, html, nothing, svg, type SVGTemplateResult, type TemplateResult } from "lit";

import { addDays, addMonths, clock, diffDays, weekday } from "../kit/dates.js";
import "../kit/ha/button.js";
import { baseStyles, C, day, dayOfMonth, errMsg, hm, icon, JuniorTab, largeText, pad, spinner, timeOf, today } from "./common.js";
import { openAdd, type AddRequest, type EntryRequest } from "./entry-open.js";
import "./entry-sheet.js";
import type { JuniorEntrySheet } from "./entry-sheet.js";
import "./journal.js";
import type { JuniorJournal } from "./journal.js";
import "./stats.js";
import type { DayData } from "./types.js";

const SLEEP_LABEL: Record<string, string> = { nap: "Nap", bedtime: "Bedtime", back_to_sleep: "Back to sleep", night: "Night", morning: "Up for the day" };

export class DayTab extends JuniorTab {
  _data: DayData | null = null;
  _error: string | null = null;
  _baby: string | null = null; // whose _data is
  _loading = false;
  _token: symbol | null = null;
  _picker: string | null = null; // the month shown in the date picker ("YYYY-MM-01"), or null when closed
  _firstDay: string | null = null; // where the log starts (greys out earlier days)
  _drawnWidth = 0;
  _resize?: ResizeObserver;
  // The journal element lives across re-renders and days (keeps its pictures).
  _journalEl: JuniorJournal = document.createElement("junior-journal");
  // The shared entry sheet: opened by `entry-edit` from the quick log or the journal.
  _sheetEl: JuniorEntrySheet = document.createElement("junior-entry-sheet");

  constructor() {
    super();
    this._journalEl.addEventListener("journal-changed", () => this.load());
    this._sheetEl.addEventListener("journal-changed", () => this.load());
    this.addEventListener("entry-edit", (ev) => {
      this._sheetEl.ctx = this.ctx;
      this._sheetEl.open((ev as CustomEvent<EntryRequest | AddRequest>).detail);
    });
    // A click outside the open picker closes it.
    this.addEventListener("click", (ev) => {
      if (!this._picker) return;
      const path = ev.composedPath() as Element[];
      if (path.some((el) => el.classList?.contains("picker") || el.classList?.contains("datebtn"))) return;
      this._picker = null;
      this.requestUpdate();
    });
  }

  // Escape closes the picker wherever the focus is.
  _onKey = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape" && this._picker) {
      this._picker = null;
      this.requestUpdate();
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    this._resize ??= new ResizeObserver(() => {
      const w = this._chartWidth();
      if (this._wide() !== this.hasAttribute("wide")) this.requestUpdate();
      else if (this._data && Math.abs(w - (this._drawnWidth || w)) > 40) this.requestUpdate();
    });
    this._resize.observe(this);
    window.addEventListener("keydown", this._onKey);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this._resize?.disconnect();
    window.removeEventListener("keydown", this._onKey);
  }

  async load(): Promise<void> {
    const ctx = this.ctx!;
    const token = (this._token = Symbol());
    this._loading = true;
    if (this._data?.date !== ctx.date || this._baby !== ctx.babyId) this._data = null;
    this.requestUpdate();
    try {
      const data = await ctx.ws<DayData>("babylog/day", { date: ctx.date });
      if (token !== this._token) return;
      this._data = data;
      this._baby = ctx.babyId;
      this._error = null;
    } catch (err) {
      if (token !== this._token) return;
      this._error = errMsg(err);
    }
    this._loading = false;
    this.requestUpdate();
  }

  // MARK: actions

  _go(date: string): void {
    this._picker = null;
    this.requestUpdate();
    this.ctx!.open("day", date);
  }

  _togglePicker(): void {
    this._picker = this._picker ? null : `${this.ctx!.date.slice(0, 7)}-01`;
    this.requestUpdate();
  }

  _month(step: number): void {
    this._picker = `${addMonths(this._picker!.slice(0, 7), step)}-01`;
    this.requestUpdate();
  }

  /** Can this day be opened (between the first logged day and today)? */
  _open(date: string): boolean {
    return date <= today() && (!this._firstDay || date >= this._firstDay);
  }

  // MARK: render

  /** The date button, previous / next, the week around the day, Today; and the picker when open. */
  _dayBar(): TemplateResult {
    const lang = this.ctx!.lang;
    const sel = this.ctx!.date;
    const now = today();
    const wd = day(sel, lang, { weekday: "long" });
    const dm = day(sel, lang, { day: "numeric", month: "long", ...(sel.slice(0, 4) === now.slice(0, 4) ? {} : { year: "numeric" }) });
    const rel = sel === now ? "Today" : sel === addDays(now, -1) ? "Yesterday" : "";
    const monday = addDays(sel, -weekday(sel));
    const week = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(monday, i);
      return html`<button class="wd${d === sel ? " on" : ""}${d === now ? " now" : ""}" data-date=${d} ?disabled=${!this._open(d)}
        title=${day(d, lang, { weekday: "long", day: "numeric", month: "long" })} @click=${() => this._go(d)}>
        <small>${day(d, lang, { weekday: "narrow" })}</small><b>${dayOfMonth(d)}</b></button>`;
    });
    return html`<div class="daybar">
      <ha-icon-button class="iconbtn prev-day" .path=${mdiChevronLeft} label="Previous day" .disabled=${!this._open(addDays(sel, -1))}
        @click=${() => this._go(addDays(sel, -1))}></ha-icon-button>
      <button class="datebtn${this._picker ? " open" : ""}" aria-haspopup="dialog" aria-expanded=${String(!!this._picker)} title="Pick a day"
        @click=${() => this._togglePicker()}>
        <b>${rel || wd}</b><small>${rel ? `${wd}, ${dm}` : dm}</small>
      </button>
      <ha-icon-button class="iconbtn next-day" .path=${mdiChevronRight} label="Next day" .disabled=${!(sel < now)}
        @click=${() => this._go(addDays(sel, 1))}></ha-icon-button>
      <div class="week">${week}</div>
      <span class="grow"></span>
      ${this._loading ? spinner() : nothing}
      <ha-button class="btn today" appearance="outlined" ?hidden=${sel === now} @click=${() => this._go(today())}>Today</ha-button>
      ${this._picker ? this._pickerHtml() : nothing}
    </div>`;
  }

  _pickerHtml(): TemplateResult {
    const lang = this.ctx!.lang;
    const first = this._picker!;
    const ym = first.slice(0, 7);
    const next = `${addMonths(ym, 1)}-01`;
    const days = diffDays(first, next);
    const lead = weekday(first); // Monday first
    const now = today();
    const prevMonth = addDays(first, -1);
    const names = Array.from({ length: 7 }, (_, i) => html`<span class="wn">${day(addDays("2024-01-01", i), lang, { weekday: "narrow" })}</span>`);
    const cells = Array.from({ length: days }, (_, i) => {
      const d = addDays(first, i);
      return html`<button class="pd${d === this.ctx!.date ? " on" : ""}${d === now ? " now" : ""}" data-date=${d} ?disabled=${!this._open(d)}
        @click=${() => this._go(d)}>${i + 1}</button>`;
    });
    return html`<div class="picker" role="dialog" aria-label="Pick a day">
      <div class="phead">
        <ha-icon-button class="iconbtn pprev" .path=${mdiChevronLeft} label="Previous month" .disabled=${!!this._firstDay && prevMonth < this._firstDay}
          @click=${() => this._month(-1)}></ha-icon-button>
        <b>${day(first, lang, { month: "long", year: "numeric" })}</b>
        <ha-icon-button class="iconbtn pnext" .path=${mdiChevronRight} label="Next month" .disabled=${next > now}
          @click=${() => this._month(1)}></ha-icon-button>
      </div>
      <div class="pgrid">${names}${Array.from({ length: lead }, () => html`<span></span>`)}${cells}</div>
      <div class="pfoot"><ha-button class="link" appearance="plain" size="s" @click=${() => this._go(today())}>Today</ha-button></div>
    </div>`;
  }

  render() {
    if (!this.ctx) return nothing;
    const d = this._data;
    const lang = this.ctx.lang;
    this._sheetEl.ctx = this.ctx;
    const large = largeText(this.ctx);
    for (const el of [this, this._journalEl, this._sheetEl]) el.toggleAttribute("large-text", large);
    this.toggleAttribute("wide", this._wide());
    if (d?.first_day) this._firstDay = d.first_day;

    let body: TemplateResult;
    if (this._error) body = html`<div class="card msg">Couldn't load the day: ${this._error}</div>`;
    else if (!d) body = html`<div class="card msg">Loading…</div>`;
    else {
      const j = this._journalEl;
      j.ctx = this.ctx;
      j.options = {
        day: d.date, add: true, groups: false, link: false,
        empty: d.today ? "Nothing logged today yet." : "Nothing logged on this day.",
      };
      // Just after midnight the day is empty: the last ones, from yesterday, until there is one.
      j.entries = d.entries.length ? d.entries : lastOnes(d);
      this._drawnWidth = this._chartWidth();
      body = html`<div class="layout">
        <junior-stats ?large-text=${large} .ctx=${this.ctx} .day=${d} @journal-changed=${() => this.load()}></junior-stats>
        <div class="main">
          <div class="card">
            <h2>${d.today ? "The day so far" : "The day"}</h2>
            ${timeline(d, lang, this._drawnWidth)}
          </div>
          <div class="card journal">
            <div class="jhead"><h2>Journal</h2><button class="add" @click=${() => openAdd(this, d.date)}>${icon(mdiPlus)}Add</button></div>
            ${j}
          </div>
        </div>
      </div>`;
    }
    return html`${this._dayBar()}${body}${this._sheetEl}`;
  }

  /** Room for the rows next to the timeline? By the tab's width: Home Assistant's sidebar takes some. */
  _wide(): boolean {
    return (this.getBoundingClientRect().width || 1000) > 838;
  }

  /** The timeline's drawing width: about its on-screen width, so text stays readable. */
  _chartWidth(): number {
    const host = this.getBoundingClientRect().width || 1000;
    const main = this._wide() ? host - 16 - Math.max(320, (host - 16) / 3) : host; // next to the rows, or full width
    return Math.round(Math.min(Math.max(main - 26, 280), 1000));
  }

  static styles = [
    baseStyles,
    css`
      .daybar {
        position: relative;
        display: flex;
        align-items: center;
        gap: 6px;
        margin-bottom: 12px;
      }
      .prev-day,
      .next-day {
        --icon-button-size: 44px;
      }
      /* A fixed width, so the week strip next to it doesn't move from day to day. */
      .datebtn {
        display: flex;
        flex-direction: column;
        align-items: center;
        line-height: 1.25;
        border: 0;
        background: none;
        color: inherit;
        font: inherit;
        cursor: pointer;
        padding: 4px 10px;
        border-radius: 12px;
        width: 230px;
        flex: none;
        box-sizing: border-box;
      }
      .datebtn:hover,
      .datebtn.open {
        background: var(--secondary-background-color);
      }
      .datebtn b {
        font-size: var(--f3);
        font-weight: 500;
      }
      .datebtn small {
        font-size: var(--f1);
        color: var(--secondary-text-color);
      }
      .today[hidden] {
        display: none;
      }
      .week {
        display: flex;
        gap: 4px;
        margin-left: 10px;
        padding-left: 12px;
        border-left: 1px solid var(--divider-color);
      }
      .wd,
      .pd {
        border: 0;
        background: none;
        color: var(--primary-text-color);
        font: inherit;
        cursor: pointer;
        border-radius: 10px;
      }
      .wd {
        width: 38px;
        padding: 4px 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 1px;
      }
      .wd small {
        font-size: var(--f1);
        color: var(--secondary-text-color);
      }
      .wd b {
        font-size: 15px;
        font-weight: 500;
      }
      .wd:hover:not([disabled]),
      .pd:hover:not([disabled]) {
        background: var(--secondary-background-color);
      }
      .wd.on,
      .pd.on {
        background: var(--primary-color);
        color: var(--text-primary-color, white);
      }
      .wd.on small {
        color: inherit;
        opacity: 0.85;
      }
      .wd.now:not(.on),
      .pd.now:not(.on) {
        box-shadow: inset 0 0 0 1.5px var(--primary-color);
      }
      .wd[disabled],
      .pd[disabled] {
        color: var(--disabled-text-color);
        cursor: default;
      }
      .wd[disabled] small {
        color: inherit;
      }
      .grow {
        flex: 1;
      }
      .picker {
        position: absolute;
        top: calc(100% + 6px);
        left: 44px;
        z-index: 5;
        width: 296px;
        box-sizing: border-box;
        padding: 10px 12px 8px;
        background: var(--card-background-color);
        border: 1px solid var(--divider-color);
        border-radius: 14px;
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18);
      }
      .phead {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 6px;
      }
      .phead b {
        font-size: var(--f2);
        font-weight: 500;
      }
      .pgrid {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 2px;
        text-align: center;
      }
      .wn {
        font-size: var(--f1);
        color: var(--secondary-text-color);
        padding: 4px 0;
      }
      .pd {
        height: 40px;
        font-size: var(--f2);
      }
      .pfoot {
        display: flex;
        justify-content: flex-end;
        padding-top: 6px;
      }
      .layout {
        display: grid;
        grid-template-columns: minmax(0, 2fr) minmax(320px, 1fr);
        gap: 16px;
        align-items: start;
      }
      .main {
        display: flex;
        flex-direction: column;
        gap: 16px;
        min-width: 0;
      }
      junior-stats {
        order: 1;
      }
      .main .card {
        padding: 12px;
      }
      .jhead {
        display: flex;
        align-items: center;
        margin-bottom: 4px;
      }
      .add {
        display: flex;
        align-items: center;
        gap: 4px;
        margin: -6px -8px -6px 0;
        padding: 8px 10px 8px 8px;
        border: 0;
        border-radius: 20px;
        background: none;
        color: var(--primary-color);
        font: inherit;
        font-size: var(--f2);
        font-weight: 500;
        cursor: pointer;
      }
      .add:hover {
        background: color-mix(in srgb, var(--primary-color) 10%, transparent);
      }
      .add .icon {
        width: 20px;
        height: 20px;
      }
      .chart {
        margin-top: 6px;
      }
      .xlab {
        font-size: calc(var(--f1) - 1px);
      }
      .xlab.first {
        text-anchor: start;
      }
      .xlab.last {
        text-anchor: end;
      }
      .nowdot {
        fill: var(--error-color, #db4437);
      }
      .feeds circle {
        stroke: var(--card-background-color);
        stroke-width: 1.5;
      }
      line.midnight {
        stroke: var(--secondary-text-color);
        stroke-dasharray: 3 3;
        opacity: 0.6;
      }
      .sideletter {
        font-size: 9px;
        font-weight: 700;
        fill: #fff;
        text-anchor: middle;
        pointer-events: none;
      }
      @media (max-width: 1100px) {
        .week {
          margin-left: 4px;
          padding-left: 8px;
        }
        .wd {
          width: 32px;
        }
      }
      :host(:not([wide])) .layout {
        grid-template-columns: minmax(0, 1fr);
        gap: 8px;
      }
      :host(:not([wide])) .main {
        gap: 8px;
      }
      :host(:not([wide])) junior-stats {
        order: 0;
      }
      @media (max-width: 480px) {
        .daybar {
          margin-bottom: 8px;
        }
        .week,
        .daybar .grow {
          display: none;
        }
        .datebtn {
          flex: 1;
          width: auto;
          min-width: 0;
        }
        /* Back to today, next to the arrow that also leads there. */
        .today {
          order: 1;
        }
        .next-day {
          order: 2;
        }
        .daybar .spinner {
          position: absolute;
          right: 52px;
        }
        .picker {
          left: 8px;
          right: 8px;
          width: auto;
        }
      }
    `,
  ];
}

/** The last feed, sleep and diaper, newest first. */
const lastOnes = (d: DayData): DayData["entries"] => [...(d.last ?? [])].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

// MARK: timeline

const SIDE: Record<string, string> = { left: "L", right: "R", breast: "B" };

/**
 * From local midnight, three rows: sleeps as bars, feeds as dots (a breast feed carries its side: L,
 * R, B) and diapers as smaller dots, over the shaded night. On today what is predicted after now is
 * pale (sleep) or hollow (feeds), at its likely time. Every mark says its times in its tooltip.
 */
export function timeline(d: DayData, lang: string, width = 760): TemplateResult {
  const W = width, E = 7; // E: room at the sides for a dot at midnight
  const top = 12, bottom = 84, H = 106;
  const y = { sleep: 20, feed: 52, diaper: 74 };
  const barH = 16;
  const origin = d.forecast ? new Date(d.forecast.start).getTime() : null;
  const m = (iso: string) => (new Date(iso).getTime() - origin!) / 60000;
  const span = d.forecast ? Math.max(1440, m(d.forecast.end)) : 1440;
  const x = (min: number) => E + (Math.min(Math.max(min, 0), span) / span) * (W - 2 * E);
  const nowMin = d.today && origin != null ? m(d.now) : null;
  const parts: SVGTemplateResult[] = [];

  // Night shading (learned bedtime / morning wake on today, else 19:00–07:00).
  const toMin = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
  const night =
    d.prediction?.bedtime && d.prediction?.morning_wake
      ? [toMin(d.prediction.bedtime), toMin(d.prediction.morning_wake)]
      : [toMin(d.night.start), toMin(d.night.end)];
  for (let n = -1; n * 1440 < span; n++) {
    const a = n * 1440 + night[0], b = (n + 1) * 1440 + night[1];
    if (b <= 0 || a >= span) continue;
    parts.push(svg`<rect x=${x(a)} y=${top} width=${x(b) - x(a)} height=${bottom - top} rx="6" class="nightbg"/>`);
  }
  // Hours, as many as fit.
  const step = [1, 2, 3, 4, 6, 8, 12].find((h) => ((W - 2 * E) / (span / 60)) * h >= 52) ?? 12;
  for (let h = 0; h * 60 <= span; h += step) {
    const xx = x(h * 60);
    const end = h === 0 ? "first" : xx > W - 20 ? "last" : "";
    parts.push(svg`<text x=${h === 0 ? 0 : end ? W : xx} y=${H - 4} class="xlab ${end}">${pad(h % 24)}:00</text>`);
  }
  if (span > 1440) parts.push(svg`<line x1=${x(1440)} x2=${x(1440)} y1=${top} y2=${bottom} class="midnight"/>`);

  const bar = (a: number, b: number, opacity = 1) =>
    svg`<rect x=${x(a)} y=${y.sleep} width=${Math.max(x(b) - x(a), 4)} height=${barH} rx="6" fill=${C.sleep} opacity=${opacity}/>`;

  // Predicted (today): under what was logged.
  if (d.forecast) {
    const tip = (e: { likely: string; earliest: string; latest: string; basis?: string }, what: string) =>
      `${what} ~${timeOf(e.likely, lang)} (${timeOf(e.earliest, lang)}–${timeOf(e.latest, lang)})${e.basis ? `: ${e.basis}` : ""}`;
    let from: { at: number; tip: string } | null = d.forecast.asleep ? { at: m(d.now), tip: "Asleep" } : null;
    for (const e of d.forecast.events) {
      if (e.type === "feed")
        parts.push(svg`<g class="mark"><title>${tip(e, "Feed")}</title><circle cx=${x(m(e.likely))} cy=${y.feed} r="5" fill="transparent" stroke=${C.bottle} stroke-width="2"/></g>`);
      else if (e.type === "sleep") from = { at: m(e.likely), tip: tip(e, SLEEP_LABEL[e.kind ?? ""] ?? "Sleep") };
      else if (from) {
        parts.push(svg`<g class="mark"><title>${`${from.tip}\n${tip(e, e.kind === "morning" ? "Up for the day" : "Wakes")}`}</title>${bar(from.at, m(e.likely), 0.35)}</g>`);
        from = null;
      }
    }
    if (from) parts.push(svg`<g class="mark"><title>${from.tip}</title>${bar(from.at, span, 0.35)}</g>`); // still asleep at the end
  }

  // Logged.
  const sleeps: SVGTemplateResult[] = [], feeds: SVGTemplateResult[] = [];
  for (const s of d.day.segments) {
    const sleep = s.kind === "sleep";
    const segEnd = s.active && nowMin != null ? nowMin : s.end;
    const tip = `${sleep ? "Sleep" : s.type === "bottle" ? "Bottle" : "Breast"} ${clock(s.start)}–${s.active ? "now" : clock(s.end)} (${hm(segEnd - s.start)})${s.amount_ml ? `, ${s.amount_ml} mL` : ""}`;
    const letter = SIDE[s.type ?? ""];
    if (sleep) sleeps.push(svg`<g class="seg"><title>${tip}</title>${bar(s.start, segEnd)}</g>`);
    else
      feeds.push(svg`<g class="seg"><title>${tip}</title><circle cx=${x(s.start)} cy=${y.feed} r=${letter ? 7.5 : 6.5} fill=${C.bottle}/>${
        letter ? svg`<text x=${x(s.start)} y=${y.feed + 3.2} class="sideletter">${letter}</text>` : nothing
      }</g>`);
  }
  parts.push(...sleeps, svg`<g class="feeds">${feeds}</g>`);
  for (const e of d.day.events) {
    if (e.kind !== "diaper") continue;
    const cx = x(e.minute), cy = y.diaper, r = 5;
    const tip = `Diaper ${clock(e.minute)}: ${[e.wet && "wet", e.pooped && "poopy"].filter(Boolean).join(" + ") || "dry"}`;
    const mark =
      e.wet && e.pooped
        ? svg`<path d="M${cx},${cy - r} A${r},${r} 0 0 0 ${cx},${cy + r} Z" fill=${C.wet}/><path d="M${cx},${cy - r} A${r},${r} 0 0 1 ${cx},${cy + r} Z" fill=${C.poopy}/>`
        : svg`<circle cx=${cx} cy=${cy} r=${r} fill=${e.pooped ? C.poopy : e.wet ? C.wet : "var(--secondary-text-color)"}/>`;
    parts.push(svg`<g class="diaper"><title>${tip}</title>${mark}</g>`);
  }
  if (nowMin != null) {
    const xx = x(nowMin);
    parts.push(svg`<line x1=${xx} x2=${xx} y1="6" y2=${bottom + 3} class="now"/><circle cx=${xx} cy="6" r="4" class="nowdot"/>`);
  }
  return html`<svg viewBox="0 0 ${W} ${H}" class="chart" style="aspect-ratio:${W}/${H}">${parts}</svg>`;
}

if (!customElements.get("junior-day-tab")) customElements.define("junior-day-tab", DayTab);
