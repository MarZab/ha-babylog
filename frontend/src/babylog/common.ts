// Shared by the Junior panel (junior-panel.ts) and its tabs: colours, formatting, Home
// Assistant's time zone, the tiles and legends, the base style and the tabs' base class. No DOM
// at import time beyond defining elements (the pure helpers are tested in
// frontend/test/babylog/common.test.ts).

import "@home-assistant/webawesome/dist/components/spinner/spinner.js";
import { css, html, LitElement, nothing, type PropertyDeclarations, type PropertyValues, type TemplateResult } from "lit";

import { dateOf, formatDate, type Loc, minutesOf } from "../kit/dates.js";
import { errorText } from "../kit/kit-panel.js";
import { cardStyles } from "../kit/styles.js";
import "../kit/ha/button.js";
import "../kit/wa-icon.js";
import type { Ctx } from "./types.js";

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
  photo: "#6fa8dc",
  diapers: "#8aaed6",
} as const;

export const FEED_LABEL: Record<string, string> = { bottle: "Bottle", left: "Left", right: "Right", breast: "Breast" };

// MARK: formatting

export const pad = (n: number): string => String(n).padStart(2, "0");

/** Minutes as "1h 05m" or "45m"; "–" for none. */
export const hm = (min: number | null | undefined): string => {
  if (min == null) return "–";
  const m = Math.round(min);
  const h = Math.floor(m / 60);
  return h ? `${h}h ${pad(m % 60)}m` : `${m}m`;
};

/** A round number at or above v for a chart's top (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10^n). */
export function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** A date ("YYYY-MM-DD") in the user's language, e.g. day("2026-12-02", "en", { weekday: "long" }). */
export const day = (date: string, lang: string, opts: Intl.DateTimeFormatOptions = {}): string =>
  formatDate(date, { language: lang } as Loc, opts);

/** The day of the month of a date (2 for "2026-12-02"). */
export const dayOfMonth = (date: string): number => Number(date.slice(8, 10));

/** An error's text (Home Assistant rejects with { code, message }). */
export const errMsg = (err: unknown): string => errorText(err);

// MARK: Home Assistant's time zone
// Stored times are UTC; everything shown (times, "today", "now") is in Home Assistant's time
// zone, whatever the browser's is. The panel sets it.

export const HA: { tz: string | undefined } = { tz: undefined };
export const setTimeZone = (tz: string | null | undefined): void => {
  HA.tz = tz || undefined;
};

/** Today's date ("YYYY-MM-DD") in Home Assistant's time zone. */
export const today = (): string => dateOf(new Date(), HA.tz);
/** Minutes since midnight now, in Home Assistant's time zone. */
export const nowMinutes = (): number => minutesOf(new Date(), HA.tz);
/** Clock time of an ISO timestamp in Home Assistant's time zone, e.g. "14:05". */
export const timeOf = (iso: string, lang: string): string =>
  new Date(iso).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", timeZone: HA.tz });

/** The Loc the kit's format functions take: the panel's language, Home Assistant's time zone. */
export const locOf = (lang: string): Loc => ({ language: lang, timeZone: HA.tz, hour12: undefined, firstDay: 1, dateOrder: undefined });

// MARK: parts

/** A chart legend: coloured squares and names. */
export const legend = (items: [string, string][]): TemplateResult =>
  html`<div class="legend">${items.map(([name, color]) => html`<span><i style="background:${color}"></i>${name}</span>`)}</div>`;

/** Summary tile; with `pct` (Day view) it fills up from the bottom to that % of a usual day (the
 * average over the week before), e.g. milk so far today. */
export function tile(label: string, value: string, sub: string, color: string, pct: number | null = null): TemplateResult {
  return html`<div class="card tile">
    ${pct == null ? nothing : html`<div class="fill" style="height:${Math.min(pct, 100)}%;background:${color}"></div>`}
    <div class="tin">
      <div class="tlabel"><i style="background:${color}"></i>${label}${pct == null
          ? nothing
          : html`<span class="pct" title="Compared with the average day in the week before">${pct}%${pct > 100 ? " ↑" : ""} of usual</span>`}</div>
      <div class="tvalue">${value}</div>
      <div class="tsub">${sub}</div>
    </div>
  </div>`;
}

export interface IconButtonOptions {
  class?: string;
  /** An @mdi/js path. */
  path: string;
  /** What it does: its tooltip, and its name for screen readers. */
  label: string;
  onClick: (ev: MouseEvent) => void;
  disabled?: boolean;
}

/** An icon-only button: Home Assistant's button, plain and round (class iconbtn). */
export function iconButton(o: IconButtonOptions): TemplateResult {
  return html`<ha-button
    class="iconbtn ${o.class ?? ""}"
    appearance="plain"
    variant="neutral"
    title=${o.label}
    ?disabled=${!!o.disabled}
    @click=${o.onClick}
    ><wa-icon .path=${o.path} label=${o.label}></wa-icon
  ></ha-button>`;
}

/** The small round spinner. */
export const spinner = (cls = ""): TemplateResult => html`<wa-spinner class="spinner ${cls}"></wa-spinner>`;

// MARK: style

/** Base style of the panel and every tab: cards, headings, chart text, tiles, buttons. */
export const baseStyles = [
  cardStyles,
  css`
    :host {
      display: block;
      color: var(--primary-text-color);
      --junior-night-bg: color-mix(in srgb, #7d6fc4 10%, transparent);
    }
    .card {
      display: block;
      padding: 16px;
      margin-bottom: 0;
      box-sizing: border-box;
      color: var(--primary-text-color);
    }
    .msg,
    .empty {
      color: var(--secondary-text-color);
      font-size: 14px;
    }
    .head {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px 16px;
      margin-bottom: 10px;
    }
    h2,
    .card h2 {
      font-size: 16px;
      font-weight: 500;
      margin: 0;
      flex: 1;
    }
    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
      font-size: 12px;
      color: var(--secondary-text-color);
    }
    .legend span {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .tlabel i,
    .legend i {
      width: 10px;
      height: 10px;
      border-radius: 3px;
      display: inline-block;
      flex: none;
    }
    .chart {
      width: 100%;
      height: auto;
      display: block;
      overflow: visible;
    }
    line.grid {
      stroke: var(--divider-color);
      stroke-width: 1;
    }
    .ylab {
      fill: var(--secondary-text-color);
      font-size: 12px;
      text-anchor: end;
    }
    .xlab {
      fill: var(--secondary-text-color);
      font-size: 12px;
      text-anchor: middle;
    }
    .avg {
      stroke: var(--primary-text-color);
      stroke-dasharray: 5 5;
      opacity: 0.45;
    }
    .avglab {
      fill: var(--secondary-text-color);
      font-size: 12px;
      text-anchor: end;
    }
    .rowbg {
      fill: var(--secondary-background-color);
      opacity: 0.35;
    }
    .nightbg {
      fill: var(--junior-night-bg);
    }
    .now {
      stroke: var(--error-color, #db4437);
      stroke-width: 2;
    }
    .tile {
      padding: 14px 16px;
      position: relative;
      overflow: hidden;
    }
    .tlabel {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--secondary-text-color);
      font-size: 14px;
    }
    .tvalue {
      font-size: 26px;
      font-weight: 500;
      margin-top: 6px;
    }
    .tsub {
      color: var(--secondary-text-color);
      font-size: 13px;
      margin-top: 2px;
    }
    .tile .fill {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      opacity: 0.18;
      transition: height 0.4s;
    }
    .tile .tin {
      position: relative;
    }
    .pct {
      margin-left: auto;
      font-size: 12px;
      color: var(--secondary-text-color);
    }
    .spinner {
      font-size: 16px;
      --track-width: 2px;
      --indicator-color: var(--primary-color);
      --track-color: var(--divider-color);
      vertical-align: middle;
    }
    /* Text buttons that read as links ("Open day ›", "set to now"). */
    .link {
      --ha-button-height: 22px;
      --wa-form-control-padding-inline: 4px;
      --wa-font-weight-action: 400;
    }
    /* Outlined pill buttons (Today, Cancel, Keep, Try again). */
    .btn {
      --ha-button-height: 30px;
      --wa-form-control-padding-inline: 12px;
    }
    /* Icon buttons (iconButton()): round, the size of Home Assistant's icon buttons. */
    .iconbtn {
      --ha-button-height: var(--icon-button-size, 36px);
      flex: none;
      color: var(--primary-text-color);
    }
    .iconbtn::part(base) {
      width: var(--icon-button-size, 36px);
      padding: 0;
      border-radius: 50%;
      color: inherit;
    }
    .iconbtn::part(label) {
      display: flex;
    }
    .iconbtn > * {
      font-size: var(--icon-size, 24px);
    }
    .iconbtn[disabled] {
      color: var(--disabled-text-color);
    }
  `,
];

// MARK: tabs

/**
 * Base class of a tab. The panel sets `ctx` (see JuniorPanel._ctx) and calls `refresh()` when the
 * app synced; `load()` runs when it is first shown and when the baby or the day changes.
 */
export abstract class JuniorTab extends LitElement {
  static properties: PropertyDeclarations = { ctx: { attribute: false } };
  declare ctx?: Ctx;

  protected willUpdate(changed: PropertyValues<this>): void {
    super.willUpdate(changed);
    if (!changed.has("ctx") || !this.ctx) return;
    const prev = changed.get("ctx") as Ctx | undefined;
    if (!prev || prev.babyId !== this.ctx.babyId || prev.date !== this.ctx.date) this.load();
  }

  /** (Re)load the tab's data; called on first show, baby/date change. */
  load(): void {}

  /** The app synced: reload what is shown (keep the scroll position). */
  refresh(): void {
    this.load();
  }
}
