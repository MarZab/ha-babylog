// Day tab: one day at a glance.
//
// Right quarter: Milk, Sleep and Diapers tiles (% of a usual day over the last 14 days; on today
// also the next predicted feed and sleep). Left: the day's timeline from midnight, one row for
// sleep and one for feeds, with what was logged and, on today, the predictions after now (to
// now + 16 h); below it the day's log: every entry of the day (notes, photos, feeds, sleeps,
// diapers) with an add box on top, editing and deleting (<junior-journal>, as on the Journal tab).
// On top the day bar: previous / next, the date (opens a month picker), the week around the day
// and Today. Data: babylog/day; writes through <junior-journal>.

import { mdiChevronLeft, mdiChevronRight } from "@mdi/js";
import { css, html, nothing, svg, type SVGTemplateResult, type TemplateResult } from "lit";

import { addDays, addMonths, clock, diffDays, weekday } from "../kit/dates.js";
import "../kit/ha/button.js";
import { baseStyles, C, day, dayOfMonth, errMsg, hm, JuniorTab, pad, spinner, tile, timeOf, today } from "./common.js";
import "./journal.js";
import type { JuniorJournal } from "./journal.js";
import "./quicklog.js";
import { nextDiaperAt, toNext } from "./quicklog.js";
import type { DayData } from "./types.js";

const SLEEP_LABEL: Record<string, string> = { nap: "Nap", bedtime: "Bedtime", back_to_sleep: "Back to sleep", night: "Night", morning: "Up for the day" };

export class DayTab extends JuniorTab {
  _data: DayData | null = null;
  _error: string | null = null;
  _loading = false;
  _token: symbol | null = null;
  _picker: string | null = null; // the month shown in the date picker ("YYYY-MM-01"), or null when closed
  _firstDay: string | null = null; // where the log starts (greys out earlier days)
  _drawnWidth = 0;
  _resize?: ResizeObserver;
  // The journal element lives across re-renders and days (keeps what is being typed).
  _journalEl: JuniorJournal = document.createElement("junior-journal");

  constructor() {
    super();
    this._journalEl.addEventListener("journal-changed", () => this.load());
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
      if (this._data && Math.abs(w - (this._drawnWidth || w)) > 40) this.requestUpdate();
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
    if (this._data?.date !== ctx.date) this._data = null;
    this.requestUpdate();
    try {
      const data = await ctx.ws<DayData>("babylog/day", { date: ctx.date });
      if (token !== this._token) return;
      this._data = data;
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
    const month = day(sel, lang, { month: "long", year: "numeric" });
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
        <span class="big">${dayOfMonth(sel)}</span>
        <span class="dtext"><b>${rel ? `${rel} · ${wd}` : wd}</b><small>${month}</small></span>
        <span class="caret">▾</span>
      </button>
      <ha-icon-button class="iconbtn next-day" .path=${mdiChevronRight} label="Next day" .disabled=${!(sel < now)}
        @click=${() => this._go(addDays(sel, 1))}></ha-icon-button>
      <div class="week">${week}</div>
      <span class="grow"></span>
      ${this._loading ? spinner() : nothing}
      <ha-button class="btn today" appearance="outlined" ?disabled=${sel === now} @click=${() => this._go(today())}>Today</ha-button>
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
    if (d?.first_day) this._firstDay = d.first_day;

    let body: TemplateResult;
    if (this._error) body = html`<div class="card msg">Couldn't load the day: ${this._error}</div>`;
    else if (!d) body = html`<div class="card msg">Loading…</div>`;
    else {
      const j = this._journalEl;
      j.ctx = this.ctx;
      j.options = {
        day: d.date, add: true, groups: false, link: false,
        empty: "Nothing logged on this day yet.",
      };
      j.entries = d.entries;
      this._drawnWidth = this._chartWidth();
      body = html`<div class="layout${d.today ? " today" : ""}">
        <div class="side">${this._tiles(d)}</div>
        <div class="main">
          <div class="card">
            <div class="head"><h2>${d.today ? "Today" : "Timeline"}</h2>${legendHtml(d.today)}</div>
            ${timeline(d, lang, this._drawnWidth)}
          </div>
          <junior-quicklog class="quicklog${d.today ? " today" : ""}" .ctx=${this.ctx} .day=${d} @journal-changed=${() => this.load()}></junior-quicklog>
          <div class="card journal"><div class="head"><h2>Journal</h2></div>${j}</div>
        </div>
      </div>`;
    }
    return html`${this._dayBar()}${body}`;
  }

  /** The timeline's drawing width: about its on-screen width, so text stays readable. */
  _chartWidth(): number {
    const host = this.getBoundingClientRect().width || 1000;
    const main = host > 870 ? host * 0.75 - 16 : host; // the left 3/4 next to the tiles, or full width
    return Math.round(Math.min(Math.max(main - 34, 320), 1000));
  }

  _tiles(d: DayData): TemplateResult {
    const s = d.summary, st = d.day;
    // The next events from the forecast: like the prediction, but never before now. The sub-line
    // says how long until each, in the same words as the mobile Quick log tiles.
    const events = d.forecast?.events ?? [];
    const nextFeed = events.find((e) => e.type === "feed");
    const nextSleep = events.find((e) => e.type !== "feed");
    const nowMs = Date.now();
    const next = (text: string) => (d.today ? html`<div class="next">${text}</div>` : nothing);
    const phr = (lead: string, due: string, target: number | null): string => {
      const n = toNext(target, nowMs);
      return n === "–" ? "–" : n === "due" ? due : `${lead} ${n}`;
    };
    const feedNext = phr("hungry in", "hungry now", nextFeed ? new Date(nextFeed.likely).getTime() : null);
    const sleepNext = !nextSleep
      ? "–"
      : nextSleep.type === "wake"
        ? phr("wakes up in", "waking up", new Date(nextSleep.likely).getTime())
        : phr("sleeps in", "ready to sleep", new Date(nextSleep.likely).getTime());
    const feeds = `${s.feeds} feed${s.feeds === 1 ? "" : "s"}${s.bottles ? ` · ${s.bottles} bottle${s.bottles === 1 ? "" : "s"}` : ""}`;
    // The forecast has no diaper event, so estimate the next change from today's interval.
    const diaperEta = nextDiaperAt(d.entries.filter((e) => e.kind === "diaper").map((e) => new Date(e.at).getTime()));
    const diaperNext = phr("diaper in", "diaper due", diaperEta);
    return html`
      <div class="tilewrap${d.today ? " with-next" : ""}">${tile("Milk", `${s.milk_ml} mL`, feeds, C.bottle, s.milk_pct)}${next(feedNext)}</div>
      <div class="tilewrap${d.today ? " with-next" : ""}">${tile("Sleep", hm(st.sleep_min), `night ${hm(st.night_sleep_min)} · naps ${hm(st.day_sleep_min)}`, C.sleep, s.sleep_pct)}${next(sleepNext)}</div>
      <div class="tilewrap${d.today ? " with-next" : ""}">${tile("Diapers", `${st.diapers}`, `${st.wet} wet · ${st.poopy} poopy`, C.wet)}${next(diaperNext)}</div>`;
  }

  static styles = [
    baseStyles,
    css`
      .daybar {
        position: relative;
        display: flex;
        align-items: center;
        gap: 6px;
        margin-bottom: 16px;
        padding: 6px 8px;
        background: var(--card-background-color);
        border: 1px solid var(--divider-color);
        border-radius: var(--ha-card-border-radius, 12px);
      }
      /* A fixed width, so the week strip next to it doesn't move from day to day. */
      .datebtn {
        display: flex;
        align-items: center;
        gap: 10px;
        border: 0;
        background: none;
        color: inherit;
        font: inherit;
        cursor: pointer;
        padding: 4px 10px 4px 4px;
        border-radius: 12px;
        text-align: left;
        width: 262px;
        flex: none;
        box-sizing: border-box;
      }
      .datebtn:hover,
      .datebtn.open {
        background: var(--secondary-background-color);
      }
      .datebtn .big {
        width: 44px;
        height: 44px;
        flex: none;
        border-radius: 12px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 21px;
        font-weight: 600;
        background: var(--primary-color);
        color: var(--text-primary-color, white);
      }
      .dtext {
        flex: 1;
        display: flex;
        flex-direction: column;
        line-height: 1.25;
        min-width: 0;
      }
      .dtext b {
        font-size: 15px;
        font-weight: 500;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .dtext small {
        font-size: 12px;
        color: var(--secondary-text-color);
      }
      .caret {
        color: var(--secondary-text-color);
        font-size: 12px;
        transition: transform 0.15s;
      }
      .datebtn.open .caret {
        transform: rotate(180deg);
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
        font-size: 11px;
        color: var(--secondary-text-color);
        text-transform: uppercase;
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
        font-size: 15px;
        font-weight: 500;
      }
      .pgrid {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 2px;
        text-align: center;
      }
      .wn {
        font-size: 11px;
        color: var(--secondary-text-color);
        padding: 4px 0;
        text-transform: uppercase;
      }
      .pd {
        height: 36px;
        font-size: 14px;
      }
      .pfoot {
        display: flex;
        justify-content: flex-end;
        padding-top: 6px;
        font-size: 14px;
      }
      .layout {
        display: grid;
        grid-template-columns: minmax(0, 3fr) minmax(0, 1fr);
        gap: 16px;
        align-items: start;
      }
      .main {
        display: flex;
        flex-direction: column;
        gap: 16px;
        min-width: 0;
        order: 1;
      }
      .side {
        display: flex;
        flex-direction: column;
        gap: 16px;
        order: 2;
      }
      /* Desktop shows the detailed side tiles; Quick log is only the buttons, on today. On a
         past day it has no buttons and its stats are hidden here, so it would be an empty box. */
      .quicklog:not(.today) {
        display: none;
      }
      .tilewrap.with-next .tile {
        border-bottom-left-radius: 0;
        border-bottom-right-radius: 0;
      }
      .tilewrap .next {
        background: var(--card-background-color);
        border: 1px solid var(--divider-color);
        border-top: 0;
        border-radius: 0 0 var(--ha-card-border-radius, 12px) var(--ha-card-border-radius, 12px);
        padding: 8px 16px;
        font-size: 13px;
        color: var(--secondary-text-color);
      }
      line.midnight {
        stroke: var(--secondary-text-color);
        stroke-dasharray: 3 3;
      }
      .sideletter {
        font-size: 10px;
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
      @media (max-width: 870px) {
        .layout {
          grid-template-columns: 1fr;
        }
        /* Every day leads with the 3-column stat strip (Quick log); the detailed side tiles,
           which repeat it, step aside on mobile. On today Quick log also carries its buttons. */
        .quicklog {
          display: block;
          order: -1;
        }
        .side {
          display: none;
        }
        .side {
          order: 0;
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 10px;
        }
        .side .tvalue {
          font-size: 20px;
        }
        .side .tile {
          padding: 10px 12px;
        }
        .side .tlabel .pct {
          display: none;
        }
      }
      @media (max-width: 480px) {
        .side {
          grid-template-columns: 1fr 1fr;
        }
        .side .tilewrap:last-child {
          grid-column: 1 / -1;
        }
        .daybar {
          padding: 4px;
          gap: 2px;
        }
        .week,
        .daybar .grow {
          display: none;
        }
        .datebtn {
          flex: 1;
          width: auto;
          min-width: 0;
          gap: 8px;
        }
        .datebtn .big {
          width: 40px;
          height: 40px;
          font-size: 19px;
        }
        .dtext b {
          font-size: 14px;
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

function legendHtml(isToday: boolean): TemplateResult {
  const items: [string, string][] = [["Sleep", C.sleep], ["Feed", C.bottle], ["Wet", C.wet], ["Poopy", C.poopy]];
  if (isToday) items.push(["Predicted", "color-mix(in srgb, var(--secondary-text-color) 35%, transparent)"]);
  return html`<div class="legend">${items.map(([n, c]) => html`<span><i style="background:${c}"></i>${n}</span>`)}</div>`;
}

// MARK: timeline

/**
 * Two rows, Sleep and Feeds, from local midnight: logged entries as solid bars (diapers as circles
 * above the rows, hours below), then on today the predictions: a pale window and a mark at the
 * likely time; a predicted sleep is a lighter bar from its likely start to its likely end.
 */
export function timeline(d: DayData, lang: string, width = 760): TemplateResult {
  // Top to bottom: diaper circles, sleep, feeds, the hour labels.
  const W = width, L = W < 500 ? 44 : 56, R = 10, rowH = 30, gap = 8;
  const top = 2, dcy = top + 8, T = top + 20;
  const span = d.forecast ? Math.max(1440, (new Date(d.forecast.end).getTime() - new Date(d.forecast.start).getTime()) / 60000) : 1440;
  const x = (min: number) => L + (Math.min(Math.max(min, 0), span) / span) * (W - L - R);
  const origin = d.forecast ? new Date(d.forecast.start).getTime() : null;
  const m = (iso: string) => (new Date(iso).getTime() - origin!) / 60000;
  // Sleep and feeds (notes and photos are in the log below).
  const rows = { sleep: T, feed: T + rowH + gap };
  const end = rows.feed + rowH;
  const H = end + 22;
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
    parts.push(svg`<rect x=${x(a)} y=${top} width=${x(b) - x(a)} height=${end - top} class="nightbg"/>`);
  }
  // Hour grid; labels as many as fit (about 44 px each).
  const step = [1, 2, 3, 4, 6, 8, 12].find((h) => ((W - L - R) / (span / 60)) * h >= 44) ?? 12;
  for (let h = 0; h * 60 <= span; h += 1) {
    const xx = x(h * 60);
    parts.push(svg`<line x1=${xx} x2=${xx} y1=${top} y2=${end + 3} class="grid ${h % 24 === 0 ? "midnight" : ""}"/>`);
    if (h % step === 0) parts.push(svg`<text x=${xx} y=${end + 17} class="xlab">${pad(h % 24)}${h % 24 === 0 && h ? " +1" : ":00"}</text>`);
  }
  for (const [name, y] of [["Sleep", rows.sleep], ["Feeds", rows.feed]] as const) {
    parts.push(svg`<rect x=${L} y=${y} width=${W - L - R} height=${rowH} rx="1" class="rowbg"/>`);
    parts.push(svg`<text x=${L - 10} y=${y + rowH / 2 + 4} class="ylab">${name}</text>`);
  }

  // Logged. Feeds as thick as sleeps, all in the bottle colour; a breast feed carries its side
  // (L, R, B). Diapers as circles over the rows.
  const SIDE: Record<string, string> = { left: "L", right: "R", breast: "B" };
  const h = rowH - 8;
  for (const s of d.day.segments) {
    const sleep = s.kind === "sleep";
    const y = (sleep ? rows.sleep : rows.feed) + (rowH - h) / 2;
    const segEnd = s.active && nowMin != null ? nowMin : s.end;
    const letter = sleep ? null : SIDE[s.type ?? ""];
    const w = Math.max(x(segEnd) - x(s.start), letter ? 12 : 3);
    const tip = `${sleep ? "Sleep" : s.type === "bottle" ? "Bottle" : "Breast"} ${clock(s.start)}–${s.active ? "now" : clock(s.end)} (${hm(segEnd - s.start)})${s.amount_ml ? `, ${s.amount_ml} mL` : ""}`;
    parts.push(svg`<g class="seg"><title>${tip}</title><rect x=${x(s.start)} y=${y} width=${w} height=${h} rx="1" fill=${sleep ? C.sleep : C.bottle}/>${
      letter ? svg`<text x=${x(s.start) + 6} y=${y + h / 2 + 4} class="sideletter">${letter}</text>` : nothing
    }</g>`);
  }
  for (const e of d.day.events) {
    if (e.kind !== "diaper") continue;
    const cx = x(e.minute), cy = dcy, r = 5;
    const tip = `Diaper ${clock(e.minute)}: ${[e.wet && "wet", e.pooped && "poopy"].filter(Boolean).join(" + ") || "dry"}`;
    const dot =
      e.wet && e.pooped
        ? svg`<path d="M${cx},${cy - r} A${r},${r} 0 0 0 ${cx},${cy + r} Z" fill=${C.wet}/><path d="M${cx},${cy - r} A${r},${r} 0 0 1 ${cx},${cy + r} Z" fill=${C.poopy}/>`
        : svg`<circle cx=${cx} cy=${cy} r=${r} fill=${e.pooped ? C.poopy : e.wet ? C.wet : "var(--secondary-text-color)"}/>`;
    parts.push(svg`<g class="diaper"><title>${tip}</title>${dot}</g>`);
  }

  // Predicted (today).
  if (d.forecast) {
    const pale = (e: { earliest: string; latest: string }, y: number, color: string) => {
      const a = x(m(e.earliest)), b = x(m(e.latest));
      return svg`<rect x=${a} y=${y + 3} width=${Math.max(b - a, 4)} height=${rowH - 6} rx="1" fill=${color} fill-opacity=".16" stroke=${color} stroke-opacity=".45" stroke-dasharray="4 3"/>`;
    };
    const mark = (e: { likely: string; earliest: string; latest: string; basis?: string }, y: number, color: string, text: string) =>
      svg`<rect class="mark" x=${x(m(e.likely)) - 2} y=${y + 1} width="4" height=${rowH - 2} rx="1" fill=${color}><title>${`${text} ~${timeOf(e.likely, lang)} (${timeOf(e.earliest, lang)}–${timeOf(e.latest, lang)}): ${e.basis}`}</title></rect>`;
    // Only the next feed and the next sleep change get their window; later predictions (each
    // built on the one before) are just their likely times.
    let sleepStart: { likely: string } | null = d.forecast.asleep ? { likely: d.now } : null;
    let feedWindow = true, sleepWindow = true;
    for (const e of d.forecast.events) {
      if (e.type === "feed") {
        if (feedWindow) parts.push(pale(e, rows.feed, C.bottle));
        parts.push(mark(e, rows.feed, C.bottle, "Feed"));
        feedWindow = false;
      } else if (e.type === "sleep") {
        if (sleepWindow) parts.push(pale(e, rows.sleep, C.sleep));
        parts.push(mark(e, rows.sleep, C.sleep, SLEEP_LABEL[e.kind ?? ""] ?? "Sleep"));
        sleepWindow = false;
        sleepStart = e;
      } else if (e.type === "wake") {
        if (sleepWindow) parts.push(pale(e, rows.sleep, C.sleep));
        sleepWindow = false;
        if (sleepStart) {
          const a = x(m(sleepStart.likely)), b = x(m(e.likely));
          parts.push(svg`<rect x=${a} y=${rows.sleep + 9} width=${Math.max(b - a, 3)} height=${rowH - 18} rx="1" fill=${C.sleep} fill-opacity=".55"/>`);
        }
        parts.push(mark(e, rows.sleep, C.night, e.kind === "morning" ? "Up for the day" : "Wakes"));
        sleepStart = null;
      }
    }
    // Still asleep at the end of the range.
    if (sleepStart) {
      const a = x(m(sleepStart.likely));
      parts.push(svg`<rect x=${a} y=${rows.sleep + 9} width=${Math.max(x(span) - a, 3)} height=${rowH - 18} rx="1" fill=${C.sleep} fill-opacity=".55"/>`);
    }
  }
  if (nowMin != null) parts.push(svg`<line x1=${x(nowMin)} x2=${x(nowMin)} y1=${top} y2=${end + 3} class="now"/>`);
  return html`<svg viewBox="0 0 ${W} ${H}" class="chart" style="aspect-ratio:${W}/${H}">${parts}</svg>`;
}

if (!customElements.get("junior-day-tab")) customElements.define("junior-day-tab", DayTab);
