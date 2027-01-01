// What babylog's websocket commands send (custom_components/babylog/websocket_api.py), as far as
// the panel reads it.

import type { Loc } from "../kit/dates.js";
import type { HomeAssistant } from "../kit/types.js";

export interface BabySettings {
  breastfeeding?: boolean;
  large_text?: boolean;
  [key: string]: unknown;
}

/** babylog/babies; the panel adds `slug` (its URL name). */
export interface Baby {
  id: string;
  name: string;
  first_day: string | null;
  settings?: BabySettings;
  slug: string;
}

/** A sleep or feed on a day's 24 h (minutes from midnight; end past `now` while active). */
export interface Segment {
  kind: "sleep" | "feed";
  type?: string; // feeds: bottle, left, right, breast
  start: number;
  end: number;
  active?: boolean;
  amount_ml?: number | null;
}

/** A diaper, note or photo at a minute of the day. */
export interface DayEvent {
  kind: "diaper" | "comment" | "photo" | string;
  minute: number;
  wet?: boolean;
  pooped?: boolean;
  comment?: string | null;
}

/** A day's totals and timeline (babylog/day's `day`, a row of babylog/days). */
export interface DayStats {
  date: string;
  segments: Segment[];
  events: DayEvent[];
  sleep_min: number;
  night_sleep_min: number;
  day_sleep_min: number;
  diapers: number;
  wet: number;
  poopy: number;
  feeds?: number;
  milk_ml?: number;
}

export type EntryKind = "comment" | "sleep" | "feeding" | "bottle" | "diaper" | "photo";

/** A log entry (babylog/entries, babylog/day's `entries`). Times are ISO with an offset. */
export interface Entry {
  id: string;
  kind: EntryKind;
  at: string;
  end?: string | null;
  date: string;
  text?: string | null;
  wet?: boolean;
  pooped?: boolean;
  left_breast?: boolean;
  right_breast?: boolean;
  amount_ml?: number | null;
  photo?: { width?: number; height?: number; video?: boolean; duration?: number } | null;
}

/** A predicted event of the forecast. */
export interface ForecastEvent {
  type: "feed" | "sleep" | "wake";
  kind?: string;
  likely: string;
  earliest: string;
  latest: string;
  basis?: string;
}

/** babylog/day. */
export interface DayData {
  date: string;
  today: boolean;
  first_day: string | null;
  summary: { milk_ml: number; feeds: number; bottles: number; milk_pct: number | null; sleep_pct: number | null };
  day: DayStats;
  night: { start: string; end: string };
  entries: Entry[];
  /** On today: the newest feed, sleep and diaper, also when they started before midnight. */
  last?: Entry[];
  now: string;
  prediction: { bedtime?: string | null; morning_wake?: string | null } | null;
  forecast: { start: string; end: string; asleep?: boolean; events: ForecastEvent[] } | null;
}

/** babylog/days. */
export interface DaysPage {
  days: DayStats[];
  next: string | null;
  first_day: string | null;
  night?: { start: string; end: string };
}

/** babylog/entries. */
export interface EntriesPage {
  entries: Entry[];
  next: string | null;
}

/** A period of babylog/statistics. */
export interface Bucket {
  start: string;
  end: string; // exclusive
  days: number;
  logged_days: number;
  partial?: boolean;
  milk_ml: number;
  feeds: number;
  bottles: number;
  breast_feeds: number;
  sleep_min: number;
  night_sleep_min: number;
  day_sleep_min: number;
  longest_sleep_min: number;
  wet: number;
  poopy: number;
  diapers: number;
  [key: string]: unknown;
}

/** babylog/statistics. */
export interface StatisticsData {
  period: string;
  buckets: Bucket[];
  next: string | null;
  first_day: string | null;
}

/** What a tab gets from the panel (junior-panel.ts, _ctx). */
export interface Ctx {
  readonly hass: HomeAssistant & { fetchWithAuth?(path: string, init?: RequestInit): Promise<Response> };
  /** The user's language (as the plain-JS panel: the profile's, else the browser's). */
  lang: string;
  /** For the kit's format functions: lang, and Home Assistant's time zone. */
  loc: Loc;
  babyId: string | null;
  baby: Baby | null;
  babies: Baby[];
  /** The day shown (the URL's, default today). */
  date: string;
  /** A babylog/* command for this baby (baby_id added). */
  ws<T = unknown>(type: string, data?: Record<string, unknown>): Promise<T>;
  /** Opens a tab of this baby, e.g. open("day", "2026-11-03"). */
  open(tab: string, day?: string | null): void;
  narrow: boolean;
}
