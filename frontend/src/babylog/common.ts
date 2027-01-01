// Shared by the Junior panel (junior-panel.ts) and its tabs: colours, formatting, Home
// Assistant's time zone, the tiles and legends, the base style and the tabs' base class. No DOM
// at import time beyond defining elements (the pure helpers are tested in
// frontend/test/babylog/common.test.ts).

import "@home-assistant/webawesome/dist/components/spinner/spinner.js";
import {
  mdiBabyBottleOutline, mdiEmoticonPoopOutline, mdiHumanBabyChangingTable, mdiImageOutline, mdiMotherHeart, mdiNoteTextOutline, mdiWater,
  mdiWeatherNight,
} from "@mdi/js";
import { css, html, LitElement, type PropertyDeclarations, type PropertyValues, svg, type SVGTemplateResult, type TemplateResult } from "lit";

import { dateOf, formatDate, type Loc, minutesOf } from "../kit/dates.js";
import { errorText } from "../kit/kit-panel.js";
import { cardStyles } from "../kit/styles.js";
import "../kit/ha/button.js";
import "../kit/ha/icon-button.js";
import type { Ctx, EntryKind } from "./types.js";

export const C = {
  sleep: "#a79ad9",
  night: "#7d6fc4",
  feed: "#f3a987",
  bottle: "#e8895f",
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

/** The Large text setting, on by default: the elements carry it as the attribute `large-text`. */
export const largeText = (ctx: Ctx | undefined): boolean => ctx?.baby?.settings?.large_text !== false;

// MARK: parts

/** A chart legend: coloured squares and names. */
export const legend = (items: [string, string][]): TemplateResult =>
  html`<div class="legend">${items.map(([name, color]) => html`<span><i style="background:${color}"></i>${name}</span>`)}</div>`;

/** An @mdi/js path as an icon in the text's colour. */
export const icon = (path: string): SVGTemplateResult => svg`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d=${path}/></svg>`;

/** What is logged, each with its icon and its colours: the class `t-<name>` sets --tint (fills) and
 * --tint-text (a version that reads as text in the light and the dark theme). */
export type Tint = "feed" | "sleep" | "wet" | "poopy" | "note" | "photo";
export const ICON: Record<EntryKind | "wet" | "poopy", string> = {
  bottle: mdiBabyBottleOutline, feeding: mdiMotherHeart, sleep: mdiWeatherNight, diaper: mdiHumanBabyChangingTable,
  comment: mdiNoteTextOutline, photo: mdiImageOutline, wet: mdiWater, poopy: mdiEmoticonPoopOutline,
};
export const TINT: Record<EntryKind, Tint> = { bottle: "feed", feeding: "feed", sleep: "sleep", diaper: "wet", comment: "note", photo: "photo" };

/** An icon in a round, pale patch of its colour. */
export const dot = (tint: Tint, path: string): TemplateResult => html`<span class="dot t-${tint}">${icon(path)}</span>`;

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
      /* Text sizes: small print, text, headings. */
      --f1: 12px;
      --f2: 14px;
      --f3: 16px;
    }
    /* The Large text setting (phones). */
    @media (max-width: 870px) {
      :host([large-text]) {
        --f1: 15px;
        --f2: 17px;
        --f3: 19px;
      }
    }
    /* Kept in step with C (the css tag cannot interpolate the string constants). The -text colours
       come from the panel, which knows whether the theme is dark. */
    .t-feed {
      --tint: #e8895f;
      --tint-text: var(--junior-feed-text, #a94d24);
    }
    .t-sleep {
      --tint: #a79ad9;
      --tint-text: var(--junior-sleep-text, #5f50a8);
    }
    .t-wet {
      --tint: #6cc5ad;
      --tint-text: var(--junior-wet-text, #23745f);
    }
    .t-poopy {
      --tint: #c99e62;
      --tint-text: var(--junior-poopy-text, #7c581f);
    }
    .t-note {
      --tint: #e9cf6f;
      --tint-text: var(--junior-note-text, #6b5a10);
    }
    .t-photo {
      --tint: #6fa8dc;
      --tint-text: var(--junior-photo-text, #2b659b);
    }
    .icon {
      width: 24px;
      height: 24px;
      fill: currentColor;
      flex: none;
      display: block;
    }
    .dot {
      width: 36px;
      height: 36px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      flex: none;
      background: color-mix(in srgb, var(--tint) 24%, var(--card-background-color));
      color: var(--tint-text);
    }
    .dot .icon {
      width: 20px;
      height: 20px;
    }
    button:focus-visible,
    a:focus-visible {
      outline: 2px solid var(--primary-color);
      outline-offset: 2px;
    }
    /* Filter and metric chips: one row that scrolls sideways on phones. */
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex: none;
      height: 36px;
      padding: 0 14px 0 10px;
      border: 1px solid var(--divider-color);
      border-radius: 18px;
      background: var(--card-background-color);
      color: var(--primary-text-color);
      font: inherit;
      font-size: var(--f2);
      white-space: nowrap;
      cursor: pointer;
    }
    .chip .icon {
      width: 20px;
      height: 20px;
      color: var(--secondary-text-color);
    }
    .chip.on {
      border-color: var(--primary-color);
      background: color-mix(in srgb, var(--primary-color) 16%, var(--card-background-color));
    }
    .chip.on .icon {
      color: var(--primary-color);
    }
    @media (max-width: 870px) {
      .chip {
        height: 40px;
        border-radius: 20px;
      }
      .chips {
        flex-wrap: nowrap;
        overflow-x: auto;
        scrollbar-width: none;
        /* to the screen's edges, so a cut-off chip shows there is more */
        margin-inline: -16px;
        padding-inline: 16px;
      }
    }
    @media (max-width: 480px) {
      .chips {
        margin-inline: -10px;
        padding-inline: 10px;
      }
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
      font-size: var(--f2);
    }
    h2,
    .card h2 {
      font-size: var(--f3);
      font-weight: 500;
      margin: 0;
      flex: 1;
    }
    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
      font-size: var(--f1);
      color: var(--secondary-text-color);
    }
    .legend span {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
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
      stroke-dasharray: 4 4;
      opacity: 0.6;
    }
    .nightbg {
      fill: var(--junior-night-bg);
    }
    .now {
      stroke: var(--error-color, #db4437);
      stroke-width: 2;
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
    /* Icon buttons (<ha-icon-button class="iconbtn">): round; --icon-button-size and --icon-size
       set their size and their icon's (36px and 24px). */
    .iconbtn {
      --ha-icon-button-size: var(--icon-button-size, 36px);
      --ha-icon-button-padding-inline: 0;
      --mdc-icon-size: var(--icon-size, 24px);
      flex: none;
      color: var(--primary-text-color);
    }
    .iconbtn[disabled] {
      color: var(--disabled-text-color);
    }
  `,
];

/** What is in an ha-adaptive-dialog (`.sheet`, with a `.shead` instead of Home Assistant's header). */
export const sheetStyles = css`
  ha-adaptive-dialog {
    --dialog-content-padding: 0;
    --ha-bottom-sheet-max-width: 460px;
    --ha-dialog-width-md: 440px;
  }
  .sheet {
    position: relative; /* the calendar's place */
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 18px;
    padding: 24px 20px 20px;
    color: var(--primary-text-color);
  }
  .shead {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .shead .dot {
    width: 44px;
    height: 44px;
  }
  .shead .dot .icon {
    width: 26px;
    height: 26px;
  }
  .shead h3 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: calc(var(--f3) + 2px);
    font-weight: 500;
  }
  .ssub {
    display: block;
    margin-top: 1px;
    font-size: var(--f1);
    font-weight: 400;
    color: var(--secondary-text-color);
    font-variant-numeric: tabular-nums;
  }
  .x {
    border: 0;
    background: none;
    cursor: pointer;
    color: var(--primary-text-color);
    padding: 10px;
    margin-right: -10px;
    border-radius: 50%;
  }
  .x:hover {
    background: var(--secondary-background-color);
  }
`;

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
