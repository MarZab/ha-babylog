// Tests of the kit's dates (do not edit, `mise run kit:update` replaces this folder).

import { afterEach, describe, expect, it, vi } from "vitest";

import * as d from "../../src/kit/dates.js";
import { fakeHass } from "./fake-hass.js";

afterEach(() => vi.useRealTimers());

describe("dates", () => {
  it("shows the server's time zone unless the profile says local", () => {
    const hass = fakeHass({}, { config: { time_zone: "Europe/Ljubljana" } });
    expect(d.timeZone(hass)).toBe("Europe/Ljubljana");
    expect(d.timeZone({ ...hass, locale: { language: "sl", time_zone: "local" } })).toBeUndefined();
    expect(d.language({ ...hass, locale: { language: "sl", time_zone: "server" } })).toBe("sl");
    expect(d.language(undefined)).toBe("en");
  });

  it("knows the date and time of an instant in a time zone", () => {
    // 23:30 UTC on 1 Dec is 00:30 on 2 Dec in Ljubljana
    vi.useFakeTimers({ now: new Date("2026-12-01T23:30:00Z") });
    expect(d.today("Europe/Ljubljana")).toBe("2026-12-02");
    expect(d.today("UTC")).toBe("2026-12-01");
    expect(d.minutesOf(new Date(), "Europe/Ljubljana")).toBe(30);
    expect(d.dateOf("2026-03-29T00:30:00Z", "Europe/Ljubljana")).toBe("2026-03-29");
    const sl = { language: "sl", timeZone: "Europe/Ljubljana", hour12: undefined, firstDay: 1, dateOrder: undefined } as const;
    expect(d.formatTime("2026-12-01T23:30:00Z", sl)).toBe("00:30");
  });

  it("writes times in 12 or 24 hours as the user's profile says", () => {
    const at = "2026-12-02T13:05:00Z";
    const hass = fakeHass({}, { config: { time_zone: "UTC" } });
    const with_ = (time_format: string) => d.loc({ ...hass, locale: { language: "en", time_format } });
    expect(d.formatTime(at, with_("language"))).toBe("01:05 PM");
    expect(d.formatTime(at, with_("24"))).toBe("13:05");
    expect(d.formatTime(at, { ...with_("12"), language: "sl" })).toMatch(/^01:05\s?(PM|pop)/i);
  });

  it("counts days across daylight saving and years", () => {
    expect(d.addDays("2026-03-28", 2)).toBe("2026-03-30"); // the clocks change on the 29th
    expect(d.diffDays("2026-03-28", "2026-03-30")).toBe(2);
    expect(d.addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(d.weekday("2026-12-07")).toBe(0); // a Monday
    expect(d.weekStart("2026-12-06")).toBe("2026-11-30");
    expect(d.addMonths("2026-11", 3)).toBe("2027-02");
    expect(d.monthOf("2026-12-02")).toBe("2026-12");
    expect(d.isoWeek("2026-12-31")).toBe(53);
    expect(d.isoWeek("2027-01-04")).toBe(1);
    expect(d.isDate("2026-12-02") && !d.isDate("2026-12-2")).toBe(true);
    expect(d.clock(905)).toBe("15:05");
    const gb = { language: "en-GB", timeZone: "UTC", hour12: undefined, firstDay: 1, dateOrder: undefined } as const;
    expect(d.formatDate("2026-12-02", gb, { day: "numeric", month: "long" })).toBe("2 December");
  });

  it("follows the profile's first weekday and date order", () => {
    const hass = { language: "en", config: { time_zone: "UTC" } } as never;
    const profile = (locale: Record<string, string>) =>
      d.loc({ ...(hass as object), locale: { language: "en-US", ...locale } } as never);
    expect(profile({ first_weekday: "sunday" }).firstDay).toBe(0);
    expect(profile({ first_weekday: "saturday" }).firstDay).toBe(6);
    expect(d.weekStart("2026-12-09", 0)).toBe("2026-12-06"); // the Sunday before
    expect(d.weekStart("2026-12-06", 0)).toBe("2026-12-06");
    expect(profile({ date_format: "YMD" }).dateOrder).toBe("YMD");
    expect(profile({ date_format: "language" }).dateOrder).toBeUndefined();
    const us = { ...profile({}), timeZone: "UTC" };
    expect(d.formatDateNumeric("2026-12-02", us)).toBe("12/2/2026");
    expect(d.formatDateNumeric("2026-12-02", { ...us, dateOrder: "DMY" })).toBe("2/12/2026");
    expect(d.formatDateNumeric("2026-12-02", { ...us, dateOrder: "YMD" })).toBe("2026/12/2");
  });
});
