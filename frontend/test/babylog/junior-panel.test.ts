// <junior-panel> (src/junior-panel.ts): the babies, the route, the tabs and the settings.

import { afterEach, describe, expect, it, vi } from "vitest";

import "../../src/junior-panel.js";
import type { JuniorPanel } from "../../src/junior-panel.js";
import { fakeHass, mount, settle } from "../kit/fake-hass.js";
import { $, $$, deferred, leave, text, toast } from "./ctx.js";

const LEON = { id: "b1", name: "Leon", first_day: "2026-11-20", settings: { breastfeeding: true } };
const MIA = { id: "b2", name: "Mia", first_day: null, settings: {} };

afterEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
});

async function panel(babies: unknown[], path = "", handlers = {}): Promise<{ el: JuniorPanel; hass: ReturnType<typeof fakeHass>; nav: string[] }> {
  const hass = fakeHass({ "babylog/babies": () => ({ babies: structuredClone(babies) }), "babylog/day": () => new Promise(() => {}), ...handlers });
  const nav: string[] = [];
  history.replaceState(null, "", `/junior${path}`); // as Home Assistant: the address, then the route
  window.addEventListener("location-changed", () => nav.push(location.pathname));
  const el = await mount<JuniorPanel>("junior-panel", {
    hass,
    route: { prefix: "/junior", path },
    panel: { component_name: "custom", url_path: "junior", title: "Junior", icon: null, config: {} },
  });
  await settle(el);
  return { el, hass, nav };
}

describe("junior-panel", () => {
  it("lists the babies when there are several", async () => {
    const { el, nav } = await panel([LEON, MIA]);
    expect($$(el, ".baby .bname").map(text)).toEqual(["Leon", "Mia"]);
    expect($$(el, ".baby .bsub").map(text)).toEqual(["Logged since November 20, 2026", "Nothing logged yet"]);
    expect(text($(el, ".title"))).toBe("Junior");
    $<HTMLElement>(el, ".baby")!.click();
    expect(nav).toEqual(["/junior/leon/day"]);
  });

  it("goes straight to the only baby's Day", async () => {
    const { nav } = await panel([LEON]);
    expect(nav).toEqual(["/junior/leon/day"]);
  });

  it("leaves the address alone when the user has left before the babies are loaded", async () => {
    const babies = deferred<unknown>();
    const { el, nav } = await panel([], "", { "babylog/babies": () => babies.promise });
    history.pushState(null, "", "/lovelace/0"); // the panel is still there for a moment
    babies.resolve({ babies: [structuredClone(LEON)] });
    await settle(el);
    expect(text($(el, ".title"))).toBe("Junior");
    expect(location.pathname).toBe("/lovelace/0");
    expect(nav).toEqual([]);
  });

  it("replaces a baby's id with its slug", async () => {
    const { nav } = await panel([LEON, MIA], "/b2/rhythm");
    expect(nav).toEqual(["/junior/mia/rhythm"]);
  });

  it("shows a baby's tabs, the tab and its ctx", async () => {
    const { el, hass } = await panel([LEON, MIA], "/leon/day/2026-11-25");
    await settle(el);
    expect(text($(el, ".title"))).toBe("Leon");
    expect($(el, ".back")).not.toBeNull();
    expect($$(el, ".tabs a").map((a) => [text(a), a.getAttribute("href"), a.classList.contains("on")])).toEqual([
      ["Day", "/junior/leon/day", true],
      ["Rhythm", "/junior/leon/rhythm", false],
      ["Journal", "/junior/leon/journal", false],
      ["Statistics", "/junior/leon/statistics", false],
    ]);
    // The tab's module loads on first show (a dynamic import): wait for it, not for a number of ticks.
    const tab = await vi.waitFor(() => {
      const found = $<HTMLElement & { ctx: { date: string; babyId: string } }>(el, "junior-day-tab");
      if (!found) throw new Error("the Day tab is not shown yet");
      return found;
    });
    expect(tab.ctx).toMatchObject({ date: "2026-11-25", babyId: "b1" });
    expect(hass.calls.filter((c) => c.type === "babylog/day")).toEqual([{ type: "babylog/day", baby_id: "b1", date: "2026-11-25" }]);
  });

  it("says when a baby is unknown, or there are none", async () => {
    let { el } = await panel([LEON, MIA], "/nobody/day");
    expect(text($(el, ".msg"))).toBe("Unknown baby. All babies");
    document.body.replaceChildren();
    ({ el } = await panel([]));
    expect(text($(el, ".msg"))).toBe("No babies yet: sync from the Junior app first.");
  });

  it("saves the breastfeeding setting from the gear", async () => {
    const save = vi.fn(() => ({}));
    const { el, hass } = await panel([LEON, MIA], "/leon/rhythm", { "babylog/baby/settings": save, "babylog/days": () => ({ days: [], next: null, first_day: null }) });
    $<HTMLElement>(el, ".gear")!.click();
    await el.updateComplete;
    const sw = $<HTMLElement & { checked: boolean }>(el, "#settings ha-switch")!;
    expect(sw.checked).toBe(true);
    sw.checked = false;
    sw.dispatchEvent(new Event("change", { bubbles: true }));
    await settle(el);
    expect(hass.calls.filter((c) => c.type === "babylog/baby/settings")).toEqual([{ type: "babylog/baby/settings", baby_id: "b1", breastfeeding: false }]);
    expect(hass.calls.filter((c) => c.type === "babylog/babies")).toHaveLength(2);
    const large = $<HTMLElement & { checked: boolean }>(el, "#settings [data-setting=large_text]")!;
    expect(large.checked).toBe(true); // on unless switched off
    large.checked = false;
    large.dispatchEvent(new Event("change", { bubbles: true }));
    await settle(el);
    expect(hass.calls.filter((c) => c.type === "babylog/baby/settings").at(-1)).toEqual({ type: "babylog/baby/settings", baby_id: "b1", large_text: false });
  });

  it("the settings of one baby do not open for the next", async () => {
    const { el } = await panel([LEON, MIA], "/leon/rhythm", { "babylog/days": () => ({ days: [], next: null, first_day: null }) });
    $<HTMLElement>(el, ".gear")!.click();
    await settle(el);
    expect($(el, "#settings")).not.toBeNull();
    for (const path of ["", "/mia/rhythm", "/leon/rhythm"]) {
      el.route = { prefix: "/junior", path };
      await settle(el);
      expect($(el, "#settings")).toBeNull();
    }
  });

  it("says when a setting was not saved, also when the settings are closing or closed", async () => {
    for (const closed of [false, true]) {
      let fail!: (e: unknown) => void;
      const { el } = await panel([LEON, MIA], "/leon/rhythm", {
        "babylog/days": () => ({ days: [], next: null, first_day: null }),
        "babylog/baby/settings": () => new Promise((_, reject) => (fail = reject)),
      });
      $<HTMLElement>(el, ".gear")!.click();
      await settle(el);
      void el._saveSetting("large_text", false);
      if (closed) {
        await leave(el);
        await vi.waitFor(() => expect($(el, "#settings")).toBeNull());
      } else $(el, "#settings")!.dispatchEvent(new CustomEvent("wa-hide", { cancelable: true }));
      fail({ code: "failed", message: `The database is closed (${closed})` });
      await settle(el);
      expect(await toast()).toMatchObject({ text: `Leon: the setting was not saved. The database is closed (${closed})`, error: true });
      el.remove();
    }
  });
});
