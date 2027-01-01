// <junior-stats>: the Day tab's rows Fed / Slept / Diaper. On today each leads with how long ago the last
// one was (or how long it is running), then what is coming, the totals and its buttons (quicklog.ts);
// on a past day the totals lead and there are no buttons.
//
//   el.ctx = ctx; el.day = DayData   // the day's babylog/day

import { css, html, nothing, type TemplateResult } from "lit";

import { dot, hm, ICON, pad, type Tint } from "./common.js";
import { JuniorQuicklog, knownEntries, nextDiaperAt, toNext } from "./quicklog.js";

const FEED_KINDS = ["bottle", "feeding"];
const TICK_MS = 10_000; // the times move by the minute
const ms = (iso: string): number => new Date(iso).getTime();

/** Minutes with their hours, also when there are none: "0h 25m". */
const time = (min: number): string => (min < 60 ? `0h ${pad(min)}m` : hm(min));

/** "1h 20m" or "420 mL" with its units in <small>. */
const value = (text: string): TemplateResult[] =>
  text.split(" ").map((part, i) => {
    const [, digits, unit] = /^([\d.,]*)(.*)$/.exec(part)!;
    return html`${i ? " " : ""}${digits}${unit && (digits || i) ? html`<small>${unit}</small>` : unit}`;
  });

interface Row {
  tint: Tint;
  icon: string;
  label: string;
  big: string;
  next?: string;
  sub: [string, string | TemplateResult];
  actions?: TemplateResult;
}

export class JuniorStats extends JuniorQuicklog {
  _timer?: ReturnType<typeof setInterval>;

  connectedCallback(): void {
    super.connectedCallback();
    this._timer = setInterval(() => {
      if (this.day?.today) this.requestUpdate();
    }, TICK_MS);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    clearInterval(this._timer);
  }

  render(): TemplateResult | typeof nothing {
    if (!this.day) return nothing;
    return html`<div class="stats">${(this.day.today ? this._today() : this._past()).map((r) => this._row(r))}</div>
      ${this._error ? html`<div class="err" role="alert">${this._error}</div>` : nothing}`;
  }

  _row(r: Row): TemplateResult {
    return html`<div class="card row t-${r.tint}">
      <div class="k">${dot(r.tint, r.icon)}${r.label}</div>
      <div class="big">${value(r.big)}</div>
      ${r.next === undefined ? nothing : html`<div class="n">${r.next}</div>`}
      <div class="sub ${r.actions ? "" : "end"}"><span>${r.sub[0]}</span><span>${r.sub[1]}</span></div>
      ${r.actions ? html`<div class="acts">${r.actions}</div>` : nothing}
    </div>`;
  }

  _feeds(): string {
    const n = this.day!.summary.feeds;
    return `${n} feed${n === 1 ? "" : "s"}`;
  }

  _today(): Row[] {
    const d = this.day!;
    const { summary: s, day: st } = d;
    const now = Date.now();
    const known = knownEntries(d);
    const since = (iso: string | null | undefined): number | null => (iso == null ? null : Math.max(0, Math.round((now - ms(iso)) / 60000)));
    const ago = (iso: string | null | undefined): string => {
      const min = since(iso);
      return min == null ? "–" : min < 1 ? "now" : time(min);
    };
    // Time to the next of each: feed and sleep from the server's forecast (feeds are predicted
    // through the night too), the diaper from today's own interval.
    const events = d.forecast?.events ?? [];
    const likely = (e: { likely: string } | undefined): number | null => (e ? ms(e.likely) : null);
    const diapers = (d.entries ?? []).filter((e) => e.kind === "diaper");
    // What is coming, not just when: "hungry in ~40m", "wakes up in ~2h", …; empty without an estimate.
    const phrase = (lead: string, due: string, at: number | null): string => {
      const n = toNext(at, now);
      return n === "–" ? "" : n === "due" ? due : `${lead} ${n}`;
    };
    const feed = this._runningFeed;
    const sleep = this._runningSleep;
    const lastFeed = known.find((e) => FEED_KINDS.includes(e.kind));
    const sleepAt = likely(events.find((e) => e.type !== "feed"));
    return [
      {
        tint: "feed", icon: ICON.bottle, label: feed ? "Feeding" : "Fed",
        big: feed ? time(since(feed.at)!) : ago(lastFeed?.end ?? lastFeed?.at),
        next: phrase("hungry in", "hungry now", likely(events.find((e) => e.type === "feed"))),
        sub: [`${s.milk_ml} mL`, this._feeds()], actions: this._feedBtn(),
      },
      {
        tint: "sleep", icon: ICON.sleep, label: sleep ? "Asleep" : "Slept",
        big: sleep ? time(since(sleep.at)!) : ago(known.find((e) => e.kind === "sleep")?.end),
        next: sleep ? phrase("wakes up in", "waking up", sleepAt) : phrase("sleeps in", "ready to sleep", sleepAt),
        sub: [hm(st.sleep_min), s.sleep_pct == null ? "" : html`<abbr title="Compared with a usual day">${s.sleep_pct}%</abbr>`],
        actions: this._sleepBtn(),
      },
      {
        tint: "wet", icon: ICON.diaper, label: "Diaper",
        big: ago(known.find((e) => e.kind === "diaper")?.at),
        next: phrase("diaper in", "diaper due", nextDiaperAt(diapers.map((e) => ms(e.at)))),
        sub: [`${st.wet} wet`, `${st.poopy} poopy`], actions: html`${this._diaperBtn("wet")}${this._diaperBtn("poopy")}`,
      },
    ];
  }

  _past(): Row[] {
    const { summary: s, day: st } = this.day!;
    return [
      { tint: "feed", icon: ICON.bottle, label: "Fed", big: `${s.milk_ml} mL`, sub: [this._feeds(), ""] },
      { tint: "sleep", icon: ICON.sleep, label: "Slept", big: hm(st.sleep_min), sub: [`night ${hm(st.night_sleep_min)}`, `naps ${hm(st.day_sleep_min)}`] },
      { tint: "wet", icon: ICON.diaper, label: st.diapers === 1 ? "Diaper" : "Diapers", big: String(st.diapers), sub: [`${st.wet} wet`, `${st.poopy} poopy`] },
    ];
  }

  static styles = [
    JuniorQuicklog.styles,
    css`
      :host {
        container-type: inline-size;
      }
      .stats {
        display: grid;
        gap: 8px;
      }
      .card.row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto auto;
        grid-template-rows: auto auto auto;
        column-gap: 10px;
        align-items: center;
        padding: 12px;
      }
      .k {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: calc(var(--f2) - 1px);
        color: var(--secondary-text-color);
      }
      .k .dot {
        width: 28px;
        height: 28px;
      }
      .k .icon {
        width: 18px;
        height: 18px;
      }
      .big {
        grid-column: 1;
        font-size: 24px;
        font-weight: 700;
        line-height: 1.1;
        margin-top: 4px;
        white-space: nowrap;
        word-spacing: -0.12em;
        font-variant-numeric: tabular-nums;
      }
      .big small {
        font-size: 0.55em;
      }
      /* The Large text setting: the times twice the size they had, smaller on narrow phones. */
      :host([large-text]) .big {
        font-size: clamp(28px, 10.4cqi, 40px);
      }
      @container (max-width: 325px) {
        :host([large-text]) .big {
          font-size: 27px;
        }
      }
      /* Under the totals too, and with its line kept when there is no estimate: the rows stay put. */
      .n {
        grid-column: 1 / 3;
        min-height: 1.3em;
        margin-top: 2px;
        font-size: calc(var(--f2) - 1px);
        font-weight: 500;
        line-height: 1.3;
        color: var(--tint-text);
        font-variant-numeric: tabular-nums;
      }
      .sub {
        grid-column: 2;
        grid-row: 1 / 3;
        align-self: end;
        display: flex;
        flex-direction: column;
        font-size: calc(var(--f1) - 0.5px);
        line-height: 1.4;
        color: var(--secondary-text-color);
        white-space: nowrap;
      }
      .sub.end {
        grid-column: 2 / 4;
        text-align: right;
      }
      .sub abbr {
        text-decoration: none;
      }
      .acts {
        grid-column: 3;
        grid-row: 1 / 4;
        align-self: stretch;
        width: 112px;
        display: grid;
        grid-auto-flow: column;
        grid-auto-columns: minmax(0, 1fr);
        gap: 6px;
      }
      .acts .act + .act,
      .acts .act:not(:only-child) {
        font-size: calc(var(--f2) - 3px);
      }
      .err {
        margin-top: 8px;
      }
    `,
  ];
}

if (!customElements.get("junior-stats")) customElements.define("junior-stats", JuniorStats);

declare global {
  interface HTMLElementTagNameMap {
    "junior-stats": JuniorStats;
  }
}
