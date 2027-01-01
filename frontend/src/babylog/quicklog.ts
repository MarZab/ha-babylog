// What the Day tab's buttons do on today (Start / Stop, Wet, Poopy): the state they show and what a
// tap writes. <junior-stats> (stats.ts) extends JuniorQuicklog and puts each button in its row.
//
//   el.ctx = ctx                 // the tab's ctx (ws, lang, hass)
//   el.day = DayData             // today's babylog/day (its entries and `last`, for the live state)
//
// Buttons (all through babylog/entry/{add,update,delete}; a running session is an open entry — no end):
// - Feed (bottle only): Start opens a running bottle; Stop opens the amount sheet ("How much did he
//   eat?", the 30-day most-common amount preselected, drag ±10, the 4 most-common as quick picks).
// - Sleep: Start opens a running sleep; Stop ends it now.
// - Stopping always means end = now. Only when it was started < 2 min ago does a sleep's Stop open
//   the sheet, so a mis-tap can be adjusted or deleted.
// - Wet / Poopy: log a fresh diaper; if one was logged in the last 10 min, the same type clears it
//   (with a toast to undo) and the other type adds to that same change.
//
// After every write it fires `journal-changed` so the Day tab reloads; the button state is read back
// from the reloaded `day`. Times are Home Assistant's local time (sent without a zone, as the journal).

import { mdiPlay, mdiStop, mdiTrashCanOutline } from "@mdi/js";
import { css, type CSSResultGroup, html, LitElement, type TemplateResult } from "lit";

import { showToast } from "../kit/toast.js";
import { local } from "./journal.js";
import { openEntry } from "./entry-open.js";
import { baseStyles, errMsg, HA, hm, ICON, icon, type Tint } from "./common.js";
import type { Ctx, DayData, Entry } from "./types.js";

const SESSION_WINDOW_MS = 2 * 60 * 1000; // "just started": the quick stop sheet lets you adjust the start
const CONTINUE_WINDOW_MS = 60 * 1000; // start within this of stopping a feed/sleep continues it
const DIAPER_WINDOW_MS = 10 * 60 * 1000; // a diaper this recent is the one Clear/Add act on

const FEED_KINDS = ["bottle", "feeding"];

// MARK: pure helpers (tested in test/babylog/quicklog.test.ts)

const ms = (iso: string): number => new Date(iso).getTime();

/** The day's entries, then (on today) the last ones, which may have started before midnight. */
export const knownEntries = (d: DayData | undefined): Entry[] => [...(d?.entries ?? []), ...(d?.last ?? [])];

/** The newest running (no-end) entry of these kinds, or null. */
export const running = (entries: Entry[] | undefined, kinds: string[]): Entry | null =>
  entries?.find((e) => kinds.includes(e.kind) && !e.end) ?? null;

/** The newest diaper within `window` ms of `now`, or null. */
export function recentDiaper(entries: Entry[] | undefined, now: number, window = DIAPER_WINDOW_MS): Entry | null {
  return entries?.find((e) => e.kind === "diaper" && !e.end && now - ms(e.at) <= window && now - ms(e.at) >= -60000) ?? null;
}

/** Whether a running session was started less than `window` ms ago. */
export const justStarted = (entry: Entry, now: number, window = SESSION_WINDOW_MS): boolean => now - ms(entry.at) < window;

/** The newest entry of these kinds that ended within `window` ms — the one a Start would continue. */
export function justStopped(entries: Entry[] | undefined, kinds: string[], now: number, window = CONTINUE_WINDOW_MS): Entry | null {
  return entries?.find((e) => kinds.includes(e.kind) && e.end != null && now - ms(e.end) >= 0 && now - ms(e.end) <= window) ?? null;
}

export type DiaperMode = "log" | "clear" | "add";

/** What tapping Wet / Poopy does, given the recent diaper (if any). */
export function diaperMode(recent: Entry | null, which: "wet" | "poopy"): DiaperMode {
  if (!recent) return "log";
  return (which === "wet" ? recent.wet : recent.pooped) ? "clear" : "add";
}

/** The most common value (ties: the larger), or null for none. */
export function mode(nums: number[]): number | null {
  const count = new Map<number, number>();
  for (const n of nums) count.set(n, (count.get(n) ?? 0) + 1);
  let best: number | null = null;
  let bestN = 0;
  for (const [v, n] of count) if (n > bestN || (n === bestN && best !== null && v > best)) ((best = v), (bestN = n));
  return best;
}

/** The `k` most common values, each distinct, sorted ascending (ties: the larger wins the slot). */
export function topValues(nums: number[], k: number): number[] {
  const count = new Map<number, number>();
  for (const n of nums) count.set(n, (count.get(n) ?? 0) + 1);
  return [...count.entries()]
    .sort((a, b) => b[1] - a[1] || b[0] - a[0])
    .slice(0, k)
    .map(([v]) => v)
    .sort((a, b) => a - b);
}

/** Estimate when the next diaper is due from recent changes (newest-first times),
 * or null if there are too few today. Uses the mean gap between the last `keep`. */
export function nextDiaperAt(times: number[], keep = 6): number | null {
  const t = times.slice(0, keep + 1);
  if (t.length < 2) return null;
  let sum = 0;
  for (let i = 0; i < t.length - 1; i++) sum += t[i] - t[i + 1];
  return t[0] + sum / (t.length - 1);
}

/** "~40m" / "~2h 10m" to a target time, "due" if it has passed, "–" if unknown. */
export function toNext(targetMs: number | null, now: number): string {
  if (targetMs == null) return "–";
  const min = Math.round((targetMs - now) / 60000);
  return min <= 0 ? "due" : `~${hm(min)}`;
}

// MARK: element

export abstract class JuniorQuicklog extends LitElement {
  static properties = { ctx: { attribute: false }, day: { attribute: false } };

  declare ctx?: Ctx;
  declare day?: DayData;

  _busy: string | null = null; // which button is writing ("feed" | "sleep" | "wet" | "poopy")
  _error: string | null = null;

  get _lang(): string {
    return this.ctx?.lang ?? navigator.language;
  }
  get _tz(): string | undefined {
    return HA.tz ?? (this.ctx?.hass?.config?.time_zone || undefined);
  }
  _clock(iso: string): string {
    return new Date(iso).toLocaleTimeString(this._lang, { hour: "2-digit", minute: "2-digit", timeZone: this._tz });
  }

  get _runningFeed(): Entry | null {
    return running(knownEntries(this.day), FEED_KINDS);
  }
  get _runningSleep(): Entry | null {
    return running(knownEntries(this.day), ["sleep"]);
  }
  get _recentDiaper(): Entry | null {
    return recentDiaper(knownEntries(this.day), Date.now());
  }

  // MARK: writes

  _changed(): void {
    this.dispatchEvent(new CustomEvent("journal-changed", { bubbles: true, composed: true }));
  }

  /** Run a write, showing which button is busy and surfacing errors; reload on success. */
  async _run(tag: string, fn: () => Promise<unknown>): Promise<void> {
    if (this._busy) return;
    this._busy = tag;
    this._error = null;
    this.requestUpdate();
    try {
      await fn();
      this._changed();
    } catch (err) {
      this._error = errMsg(err);
    }
    this._busy = null;
    this.requestUpdate();
  }

  _nowLocal(offsetMs = 0): string {
    return local(new Date(Date.now() + offsetMs), this._tz);
  }

  _feedTap(): void {
    const feed = this._runningFeed;
    if (!feed) {
      void this._run("feed", () => this._startOrContinue(FEED_KINDS, "bottle"));
      return;
    }
    const bottle = feed.kind === "bottle";
    openEntry(this, {
      kind: feed.kind, mode: "edit", entry: feed, quick: true, endNow: true,
      title: bottle ? "How much did he eat?" : undefined,
      subtitle: `${bottle ? "Bottle" : "Breast"}, started ${this._clock(feed.at)}`,
    });
  }

  _sleepTap(): void {
    const sleep = this._runningSleep;
    if (!sleep) {
      void this._run("sleep", () => this._startOrContinue(["sleep"], "sleep"));
    } else if (justStarted(sleep, Date.now())) {
      // Just started: open the sheet so a mis-tap can be adjusted or deleted.
      openEntry(this, { kind: "sleep", mode: "edit", entry: sleep, quick: true, endNow: true, subtitle: `Started ${this._clock(sleep.at)}` });
    } else {
      void this._run("sleep", () => this.ctx!.ws("babylog/entry/update", { entry_id: sleep.id, end: this._nowLocal() }));
    }
  }

  /** Start a new session, or — if one of these kinds was stopped in the last minute — reopen it
   * (clear its end) so the Stop was undone and the same session continues. */
  _startOrContinue(kinds: string[], newKind: string): Promise<unknown> {
    const stopped = justStopped(knownEntries(this.day), kinds, Date.now());
    return stopped
      ? this.ctx!.ws("babylog/entry/update", { entry_id: stopped.id, end: null })
      : this.ctx!.ws("babylog/entry/add", { kind: newKind });
  }

  _diaperTap(which: "wet" | "poopy"): void {
    const recent = this._recentDiaper;
    const action = diaperMode(recent, which);
    const other = which === "wet" ? "pooped" : "wet";
    const key = which === "wet" ? "wet" : "pooped";
    if (action === "log") {
      void this._run(which, () => this.ctx!.ws("babylog/entry/add", { kind: "diaper", wet: which === "wet", pooped: which === "poopy" }));
    } else if (action === "add") {
      void this._run(which, () => this.ctx!.ws("babylog/entry/update", { entry_id: recent!.id, [key]: true }));
    } else {
      void this._clearDiaper(recent!, which, key, other);
    }
  }

  /** Clear one side of a recent diaper: unset it (keeping the other), or delete a diaper that only had
   * this side. A toast offers to undo. */
  async _clearDiaper(recent: Entry, which: "wet" | "poopy", key: "wet" | "pooped", other: "wet" | "pooped"): Promise<void> {
    if (this._busy) return;
    const ctx = this.ctx!; // this baby's, whichever is shown when Undo is pressed
    const bothSides = recent.wet && recent.pooped;
    await this._run(which, () =>
      bothSides
        ? ctx.ws("babylog/entry/update", { entry_id: recent.id, [key]: false })
        : ctx.ws("babylog/entry/delete", { entry_id: recent.id }));
    if (this._error) return;
    // Not through _run(): the toast shows why an undo failed, and it also works during another write.
    const undo = async (): Promise<void> => {
      if (bothSides) await ctx.ws("babylog/entry/update", { entry_id: recent.id, [key]: true });
      else await ctx.ws("babylog/entry/add", { kind: "diaper", at: local(recent.at, this._tz), [key]: true, [other]: false, text: recent.text || null });
      this._changed();
    };
    showToast(this, { text: `Cleared ${which} diaper`, action: { label: "Undo", run: undo } });
  }

  // MARK: buttons

  /** `full` says it all (the button's name for screen readers and its tooltip); `label` is what fits. */
  _btn(tint: Tint, o: { label: string; full: string; icon: string; variant?: "running" | "ghost"; onClick: () => void }): TemplateResult {
    return html`<button class="act ${tint} t-${tint} ${o.variant ?? ""}" aria-label=${o.full} title=${o.full} ?disabled=${this._busy === tint}
      @click=${o.onClick}>${icon(o.icon)}<span class="lab">${o.label}</span></button>`;
  }

  _feedBtn(): TemplateResult {
    const onClick = () => this._feedTap();
    return this._runningFeed
      ? this._btn("feed", { label: "Stop", full: "Stop feeding", icon: mdiStop, variant: "running", onClick })
      : this._btn("feed", { label: "Start", full: "Start feeding", icon: mdiPlay, onClick });
  }

  _sleepBtn(): TemplateResult {
    const onClick = () => this._sleepTap();
    return this._runningSleep
      ? this._btn("sleep", { label: "Stop", full: "Stop sleep", icon: mdiStop, variant: "running", onClick })
      : this._btn("sleep", { label: "Start", full: "Start sleep", icon: mdiPlay, onClick });
  }

  _diaperBtn(which: "wet" | "poopy"): TemplateResult {
    const recent = this._recentDiaper;
    const onClick = () => this._diaperTap(which);
    const when = recent ? this._clock(recent.at) : "";
    switch (diaperMode(recent, which)) {
      case "add":
        return this._btn(which, { label: "Add", full: `Add ${which} to the ${when} diaper`, icon: ICON[which], onClick });
      case "clear":
        return this._btn(which, { label: "Clear", full: `Clear ${which} from the ${when} diaper`, icon: mdiTrashCanOutline, variant: "ghost", onClick });
      default:
        return this._btn(which, { label: which === "wet" ? "Wet" : "Poopy", full: which === "wet" ? "Wet diaper" : "Poopy diaper", icon: ICON[which], onClick });
    }
  }

  static styles: CSSResultGroup = [
    baseStyles,
    css`
      .act {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 4px;
        min-width: 0;
        padding: 0 2px;
        border: 2px solid transparent;
        border-radius: 12px;
        background: color-mix(in srgb, var(--tint) 20%, var(--card-background-color));
        color: var(--tint-text);
        font: inherit;
        font-size: var(--f2);
        font-weight: 500;
        cursor: pointer;
        touch-action: manipulation;
      }
      .act:hover {
        background: color-mix(in srgb, var(--tint) 30%, var(--card-background-color));
      }
      .act .icon {
        width: 28px;
        height: 28px;
      }
      .act.running {
        background: var(--tint-text);
        color: var(--card-background-color);
      }
      .act.ghost {
        background: none;
        border: 2px dashed color-mix(in srgb, var(--tint) 60%, var(--card-background-color));
      }
      .act[disabled] {
        opacity: 0.6;
        cursor: default;
      }
      .err {
        color: var(--error-color, #db4437);
        font-size: var(--f2);
      }
    `,
  ];
}
