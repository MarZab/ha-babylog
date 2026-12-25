// <junior-stats>: the Day tab's three stat tiles (Fed / Slept / Diaper) for one day. On today each
// tile leads with how long ago the last one was, then what is coming ("hungry in ~40m"), then the
// running total (small, muted); on a past day the total leads. Shown in the Day tab's side column:
// stacked on desktop, a 3-up strip above everything on phones.
//
//   el.day = DayData   // the day's babylog/day (summary + entries, for the live state)

import { css, html, LitElement, nothing, type PropertyDeclarations, type TemplateResult } from "lit";

import { baseStyles, C, hm } from "./common.js";
import { knownEntries, nextDiaperAt, running, toNext } from "./quicklog.js";
import type { DayData } from "./types.js";

const FEED_KINDS = ["bottle", "feeding"];
const ms = (iso: string): number => new Date(iso).getTime();

type Big = { num: string; unit?: string };

export class JuniorStats extends LitElement {
  static properties: PropertyDeclarations = { day: { attribute: false } };
  declare day?: DayData;
  _tick = 0; // bumped every second while a session runs, to redraw the live timers
  _timer?: ReturnType<typeof setInterval>;

  connectedCallback(): void {
    super.connectedCallback();
    this._syncTimer();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this._stopTimer();
  }

  updated(): void {
    this._syncTimer();
  }

  _syncTimer(): void {
    const live = Boolean(this.day?.today && (running(knownEntries(this.day), FEED_KINDS) || running(knownEntries(this.day), ["sleep"])));
    if (live && !this._timer) this._timer = setInterval(() => void this._tickNow(), 1000);
    else if (!live) this._stopTimer();
  }

  _tickNow(): void {
    this._tick++;
    this.requestUpdate();
  }

  _stopTimer(): void {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = undefined;
    }
  }

  render(): TemplateResult | typeof nothing {
    if (!this.day) return nothing;
    void this._tick; // read, so the ticker redraws the live timers
    const d = this.day;
    const s = d.summary, st = d.day;
    const today = d.today;
    const now = Date.now();
    const entries = d.entries ?? [];
    const known = knownEntries(d);
    const runningFeed = running(known, FEED_KINDS);
    const sleepNow = running(known, ["sleep"]);
    const sinceMin = (iso: string | null | undefined): number | null => (iso == null ? null : Math.max(0, Math.round((now - ms(iso)) / 60000)));
    const agoBig = (iso: string | null | undefined): Big => {
      const min = sinceMin(iso);
      return min == null ? { num: "–" } : min < 1 ? { num: "just now" } : { num: hm(min), unit: "ago" };
    };
    const pct = (v: number | null): TemplateResult | typeof nothing =>
      v == null ? nothing : html` · <span class="p" style="color:${v > 100 ? "var(--c-ok)" : "var(--c-under)"}">${v}%</span>`;

    const lastFeed = known.find((e) => FEED_KINDS.includes(e.kind));
    const diapers = entries.filter((e) => e.kind === "diaper");

    // Time to the next of each: feed/sleep from the server forecast (feeds are predicted
    // through the night too), the diaper from today's own interval.
    const events = d.forecast?.events ?? [];
    const likelyMs = (e: { likely: string } | undefined): number | null => (e ? ms(e.likely) : null);
    const feedNext = toNext(likelyMs(events.find((e) => e.type === "feed")), now);
    const sleepNext = toNext(likelyMs(events.find((e) => e.type !== "feed")), now);
    const diaperNext = toNext(nextDiaperAt(diapers.map((e) => ms(e.at))), now);
    // Say what is coming, not just when: "hungry in ~40m", "wakes up in ~2h", …
    const phrase = (lead: string, due: string, n: string): string => (n === "–" ? "" : n === "due" ? due : `${lead} ${n}`);

    const feeds = `${s.feeds} feed${s.feeds === 1 ? "" : "s"}`;
    const feedBig: Big = today ? (runningFeed ? { num: "feeding", unit: "now" } : agoBig(lastFeed?.end ?? lastFeed?.at)) : { num: `${s.milk_ml} mL` };
    const feedSub = today ? html`${s.milk_ml} mL · ${feeds}` : feeds;
    const sleepBig: Big = today
      ? (sleepNow ? { num: "asleep", unit: hm(sinceMin(sleepNow.at) ?? 0) } : agoBig(known.find((e) => e.kind === "sleep")?.end))
      : { num: hm(st.sleep_min) };
    const sleepSub = today ? html`${hm(st.sleep_min)}${pct(s.sleep_pct)}` : `night ${hm(st.night_sleep_min)} · naps ${hm(st.day_sleep_min)}`;
    const diaperBig: Big = today ? agoBig(known.find((e) => e.kind === "diaper")?.at) : { num: String(st.diapers) };
    const diaperSub = `${st.wet} wet · ${st.poopy} poopy`;
    const sleepPhrase = sleepNow ? phrase("wakes up in", "waking up", sleepNext) : phrase("sleeps in", "ready to sleep", sleepNext);

    // On today the "next" row is always rendered (empty when there is no estimate) and given a
    // fixed height, so every tile has the same rows at the same heights and their lines line up.
    const stat = (k: string, color: string, big: Big, next: string | null, sub: TemplateResult | string, fill: number | null): TemplateResult => html`
      <div class="qstat">
        ${fill == null ? nothing : html`<div class="fill" style="height:${Math.min(fill, 100)}%;background:${color}"></div>`}
        <div class="in">
          <div class="k"><i style="background:${color}"></i>${k}</div>
          <div class="big"><b>${big.num}</b>${big.unit ? html`<span class="u">${big.unit}</span>` : nothing}</div>
          ${next === null ? nothing : html`<div class="n" style="color:${color}">${next}</div>`}
          <div class="sub">${sub}</div>
        </div>
      </div>`;
    return html`<div class="stats">
      ${stat("Fed", C.bottle, feedBig, today ? phrase("hungry in", "hungry now", feedNext) : null, feedSub, s.milk_pct)}
      ${stat("Slept", C.sleep, sleepBig, today ? sleepPhrase : null, sleepSub, s.sleep_pct)}
      ${stat("Diaper", C.wet, diaperBig, today ? phrase("diaper in", "diaper due", diaperNext) : null, diaperSub, null)}
    </div>`;
  }

  static styles = [
    baseStyles,
    css`
      :host {
        display: block;
        /* kept in step with common.ts C.* (the css tag cannot interpolate the string constants). */
        --c-bottle: #e8895f;
        --c-sleep: #a79ad9;
        --c-wet: #6cc5ad;
        --c-poopy: #c99e62;
        --c-ok: #4a9c7e;
        --c-under: #e8895f;
      }
      /* Desktop: the tiles stack down the narrow side column. Phones lay them 3-up (below). */
      .stats {
        display: grid;
        grid-template-columns: 1fr;
        gap: 10px;
      }
      .qstat {
        background: var(--card-background-color);
        border: 1px solid var(--divider-color);
        border-radius: 12px;
        padding: 9px 11px;
        position: relative;
        overflow: hidden;
      }
      .qstat .fill {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        opacity: 0.16;
      }
      .qstat .in {
        position: relative;
        height: 100%;
        display: flex;
        flex-direction: column;
        justify-content: space-evenly;
        gap: 4px;
      }
      .qstat .k {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: var(--secondary-text-color);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .qstat .k i {
        width: 9px;
        height: 9px;
        border-radius: 3px;
        flex: none;
      }
      /* Time ago leads, big (a prominent number with a small unit); "next up" is the prominent,
         tinted line; the total is small and muted. */
      .qstat .big {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .qstat .big b {
        font-size: 20px;
        font-weight: 700;
      }
      .qstat .big .u {
        font-size: 11px;
        color: var(--secondary-text-color);
        margin-left: 3px;
      }
      .qstat .n {
        font-size: 12.5px;
        font-weight: 600;
        line-height: 1.25;
        /* two lines reserved, so a wrapping phrase and a short one keep the rows aligned */
        min-height: 2.5em;
        font-variant-numeric: tabular-nums;
      }
      .qstat .sub {
        font-size: 11px;
        color: var(--secondary-text-color);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .qstat .p {
        font-weight: 600;
      }
      @media (max-width: 870px) {
        .stats {
          grid-template-columns: 1fr 1fr 1fr;
          grid-auto-rows: 1fr; /* the three tiles share one row, same height */
          gap: 8px;
        }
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
