// Dates and times in Home Assistant's time zone (from ha-integration-kit; do not edit,
// `mise run kit:update` replaces frontend/src/kit/).
//
// A date is a "YYYY-MM-DD" string, local to the time zone the user sees (timeZone(hass)). Day
// arithmetic runs on UTC midnights, so neither the browser's time zone nor a daylight saving
// change ever shifts a day. Timestamps (ISO strings with an offset, as Home Assistant sends them)
// are shown in that time zone too.

import type { HomeAssistant } from "./types.js";

/** The time zone to show: the server's, or the browser's when the user's profile says so.
 * undefined means the browser's (what Intl takes for "local"). */
export function timeZone(hass: HomeAssistant | undefined): string | undefined {
  if (hass?.locale?.time_zone === "local") return undefined;
  return hass?.config?.time_zone || undefined;
}

/** The user's language, as Intl takes it ("en", "sl", "en-GB"). */
export function language(hass: HomeAssistant | undefined): string {
  return hass?.locale?.language || hass?.language || "en";
}

/** How the user wants dates and times shown (their profile): language, time zone, 12 or 24
 * hours, the week's first day and the order of numeric dates. */
export interface Loc {
  language: string;
  timeZone: string | undefined;
  /** undefined: as the language usually writes times. */
  hour12: boolean | undefined;
  /** The week's first day: 0 Sunday, 1 Monday … 6 Saturday (as Date.getDay counts). */
  firstDay: number;
  /** Numeric dates' order; undefined: as the language writes them. */
  dateOrder: "DMY" | "MDY" | "YMD" | undefined;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** The week's first day as Home Assistant works it out (first_weekday.ts): a day the user chose,
 * or the language's (Intl weekInfo), else Monday. */
function firstDayOf(choice: string | undefined, lang: string): number {
  if (choice && DAYS.includes(choice)) return DAYS.indexOf(choice);
  try {
    const locale = new Intl.Locale(lang) as Intl.Locale & {
      weekInfo?: { firstDay: number };
      getWeekInfo?: () => { firstDay: number };
    };
    const info = locale.getWeekInfo?.() ?? locale.weekInfo;
    if (info) return info.firstDay % 7;
  } catch {
    // an unknown language: Monday
  }
  return 1;
}

export function loc(hass: HomeAssistant | undefined): Loc {
  const format = hass?.locale?.time_format;
  const hour12 =
    format === "12"
      ? true
      : format === "24"
        ? false
        : format === "system"
          ? new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12
          : undefined;
  const lang = language(hass);
  const order = hass?.locale?.date_format;
  return {
    language: lang,
    timeZone: timeZone(hass),
    hour12,
    firstDay: firstDayOf(hass?.locale?.first_weekday, lang),
    dateOrder: order === "DMY" || order === "MDY" || order === "YMD" ? order : undefined,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

function parts(instant: Date, tz: string | undefined): Record<string, string> {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return Object.fromEntries(fmt.formatToParts(instant).map((p) => [p.type, p.value]));
}

/** The date of an instant (a Date or an ISO timestamp) in a time zone. */
export function dateOf(instant: Date | string, tz: string | undefined): string {
  const p = parts(new Date(instant), tz);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Today in a time zone. */
export const today = (tz: string | undefined): string => dateOf(new Date(), tz);

/** Minutes since midnight of an instant (default now) in a time zone. */
export function minutesOf(instant: Date | string, tz: string | undefined): number {
  const p = parts(new Date(instant), tz);
  return Number(p.hour) * 60 + Number(p.minute);
}

export const isDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

const toUTC = (date: string): Date => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const fromUTC = (d: Date): string => d.toISOString().slice(0, 10);

export function addDays(date: string, n: number): string {
  const d = toUTC(date);
  d.setUTCDate(d.getUTCDate() + n);
  return fromUTC(d);
}

/** b - a in days. */
export const diffDays = (a: string, b: string): number =>
  Math.round((toUTC(b).getTime() - toUTC(a).getTime()) / 86_400_000);

/** Monday 0 … Sunday 6. */
export const weekday = (date: string): number => (toUTC(date).getUTCDay() + 6) % 7;

/** The first day of a date's week: Monday, or `firstDay` (a Loc's, 0 Sunday … 6 Saturday). */
export const weekStart = (date: string, firstDay = 1): string =>
  addDays(date, -((toUTC(date).getUTCDay() - firstDay + 7) % 7));

/** "YYYY-MM" of a date. */
export const monthOf = (date: string): string => date.slice(0, 7);

/** "YYYY-MM" n months after another. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  return fromUTC(new Date(Date.UTC(y, m - 1 + n, 1))).slice(0, 7);
}

/** The ISO 8601 week number of a date. */
export function isoWeek(date: string): number {
  const thursday = toUTC(addDays(date, 3 - weekday(date)));
  const jan1 = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  return 1 + Math.floor((thursday.getTime() - jan1) / 86_400_000 / 7);
}

/** A date in the user's language: formatDate("2026-12-02", loc, { weekday: "short" }). */
export function formatDate(date: string, l: Loc, opts: Intl.DateTimeFormatOptions = {}): string {
  return toUTC(date).toLocaleDateString(l.language, { timeZone: "UTC", ...opts });
}

/** A date in numbers, in the order the user chose (as Home Assistant's formatDateNumeric):
 * "2.12.2026", "12/2/2026" or "2026/12/2". */
export function formatDateNumeric(date: string, l: Loc): string {
  const fmt = new Intl.DateTimeFormat(l.language, {
    timeZone: "UTC",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  });
  if (!l.dateOrder) return fmt.format(toUTC(date));
  const p = fmt.formatToParts(toUTC(date));
  const part = (type: string) => p.find((x) => x.type === type)?.value ?? "";
  const sep = p.find((x) => x.type === "literal")?.value ?? "/";
  const last = p[p.length - 1]?.type === "literal" ? p[p.length - 1].value : "";
  const [d, m, y] = [part("day"), part("month"), part("year")];
  const ordered = { DMY: [d, m, y], MDY: [m, d, y], YMD: [y, m, d] }[l.dateOrder];
  return ordered.join(sep) + last;
}

/** A timestamp's clock time as the user wants it: "14:05" or "2:05 PM". */
export function formatTime(instant: Date | string, l: Loc): string {
  return new Date(instant).toLocaleTimeString(l.language, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: l.timeZone,
    hour12: l.hour12,
  });
}

/** A timestamp as date and time as the user wants it: "2 Dec 2026, 14:05". */
export function formatDateTime(instant: Date | string, l: Loc): string {
  return new Date(instant).toLocaleString(l.language, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: l.timeZone,
    hour12: l.hour12,
  });
}

/** Minutes as a clock time: 905 -> "15:05". */
export const clock = (minutes: number): string =>
  `${pad(Math.floor(minutes / 60) % 24)}:${pad(Math.floor(minutes % 60))}`;
