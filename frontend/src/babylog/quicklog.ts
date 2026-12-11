// <junior-quicklog>: the Day tab's quick-log for today — four big adaptive buttons whose label says
// what the next tap will do, and (on phones) a strip of light stats on top.
//
//   el.ctx = ctx                 // the tab's ctx (ws, lang, hass)
//   el.day = DayData             // today's babylog/day (stats + today's entries, for the live state)
//
// Buttons (all through babylog/entry/{add,update,delete}; a running session is an open entry — no end):
// - Feed (bottle only): Start feeding opens a running bottle; Stop feeding opens the amount sheet
//   ("How much did he eat?", the 30-day most-common amount preselected, drag ±10, the 4 most-common
//   as quick picks). Save fills end + amount; Skip logs with no amount.
// - Sleep: Start sleep opens a running sleep; Stop sleep ends it now.
// - Re-tapping a running feed/sleep always stops it (end = now). Only when it was started < 2 min ago
//   the stop sheet adds a time slider so the event ends now and starts at (now − slider).
// - Wet / Poopy: log a fresh diaper; if one was logged in the last 10 min, the same type clears it
//   (with a toast to undo) and the other type adds to that same change.
//
// After every write it fires `journal-changed` so the Day tab reloads; the button state is read back
// from the reloaded `day`. Times are Home Assistant's local time (sent without a zone, as the journal).

import { mdiBabyBottleOutline, mdiClose, mdiEmoticonPoopOutline, mdiTrashCanOutline, mdiWater, mdiWeatherNight } from "@mdi/js";
import { css, html, LitElement, nothing, type PropertyValues, type SVGTemplateResult, svg, type TemplateResult } from "lit";

import "../kit/ha/button.js";
import { local } from "./journal.js";
import { baseStyles, C, errMsg, HA, hm, pad } from "./common.js";
import type { Ctx, DayData, Entry } from "./types.js";

const SESSION_WINDOW_MS = 2 * 60 * 1000; // "just started": the backdate slider shows under this
const CONTINUE_WINDOW_MS = 60 * 1000; // start within this of stopping a feed/sleep continues it
const DIAPER_WINDOW_MS = 10 * 60 * 1000; // a diaper this recent is the one Clear/Add act on
const DEFAULT_AMOUNT = 120; // when there is no history yet
const AMOUNT_STEP = 10;
const AMOUNT_MAX = 2000;
const SLIDER_MAX_MIN = 30; // the backdate slider's far end
const TOAST_MS = 6000;

const FEED_KINDS = ["bottle", "feeding"];

// MARK: pure helpers (tested in test/babylog/quicklog.test.ts)

const ms = (iso: string): number => new Date(iso).getTime();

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

/** A live duration: "0:48", "32:10", "1h 24m". */
export function liveDur(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${pad(m)}m` : `${m}:${pad(s % 60)}`;
}

const icon = (path: string): SVGTemplateResult => svg`<svg viewBox="0 0 24 24"><path d=${path}/></svg>`;
const KIND_ICON: Record<string, string> = { feed: mdiBabyBottleOutline, sleep: mdiWeatherNight, wet: mdiWater, poopy: mdiEmoticonPoopOutline };

// MARK: element

interface FeedSheet {
  kind: "feed";
  entry: Entry;
  amount: number;
  slider: boolean;
  back: number; // the backdate slider's minutes (start = now − back)
  saving: boolean;
  error: string | null;
}
interface SleepSheet {
  kind: "sleep";
  entry: Entry;
  slider: true;
  back: number;
  saving: boolean;
  error: string | null;
}
type Sheet = FeedSheet | SleepSheet;

export class JuniorQuicklog extends LitElement {
  static properties = { ctx: { attribute: false }, day: { attribute: false } };

  declare ctx?: Ctx;
  declare day?: DayData;

  _sheet: Sheet | null = null;
  _toast: { text: string; undo: () => void } | null = null;
  _busy: string | null = null; // which button is writing ("feed" | "sleep" | "wet" | "poopy")
  _error: string | null = null;
  _amounts: number[] | null = null; // bottle amounts over 30 days, fetched lazily for the sheet
  // A sleep still running from before today (a night sleep) isn't in today's entries; found once via
  // the forecast's `asleep` flag, keyed by baby+date so it is not reused across days.
  _overnight: { key: string; entry: Entry | null } | null = null;
  _overnightLoading = false;
  _tick = 0; // bumped every second while a session is running, to redraw the live timer
  _timer?: ReturnType<typeof setInterval>;
  _toastTimer?: ReturnType<typeof setTimeout>;
  _drag: { startY: number; startVal: number } | null = null;

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this._stopTimer();
    if (this._toastTimer) clearTimeout(this._toastTimer);
  }

  protected updated(_changed: PropertyValues<this>): void {
    this._ensureOvernight();
    // Run the 1 s ticker only while something is running.
    if (this._runningFeed || this._runningSleep) this._startTimer();
    else this._stopTimer();
  }

  /** When the forecast says the baby is asleep but no running sleep is in today's entries, the sleep
   * started before midnight — fetch the open entry once so Stop sleep has its id and start. */
  _ensureOvernight(): void {
    const d = this.day;
    if (!d?.today || !d.forecast?.asleep || this._sleepFromEntries) return;
    const key = `${this.ctx?.babyId}:${d.date}`;
    if (this._overnight?.key === key || this._overnightLoading) return;
    void this._loadOvernight(key);
  }

  async _loadOvernight(key: string): Promise<void> {
    this._overnightLoading = true;
    try {
      const res = await this.ctx!.ws<{ entries: Entry[] }>("babylog/entries", { kinds: ["sleep"], limit: 5 });
      this._overnight = { key, entry: res.entries.find((e) => !e.end) ?? null };
    } catch {
      this._overnight = { key, entry: null };
    }
    this._overnightLoading = false;
    this.requestUpdate();
  }

  _startTimer(): void {
    this._timer ??= setInterval(() => {
      this._tick++;
      this.requestUpdate();
    }, 1000);
  }
  _stopTimer(): void {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = undefined;
    }
  }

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
    return running(this.day?.entries, FEED_KINDS);
  }
  get _sleepFromEntries(): Entry | null {
    return running(this.day?.entries, ["sleep"]);
  }
  get _overnightSleep(): Entry | null {
    const key = `${this.ctx?.babyId}:${this.day?.date}`;
    return this._overnight?.key === key ? this._overnight.entry : null;
  }
  get _runningSleep(): Entry | null {
    return this._sleepFromEntries ?? (this.day?.forecast?.asleep ? this._overnightSleep : null);
  }
  get _recentDiaper(): Entry | null {
    return recentDiaper(this.day?.entries, Date.now());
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
    if (feed) void this._openFeedSheet(feed);
    else void this._run("feed", () => this._startOrContinue(FEED_KINDS, "bottle"));
  }

  _sleepTap(): void {
    const sleep = this._runningSleep;
    if (!sleep) {
      void this._run("sleep", () => this._startOrContinue(["sleep"], "sleep"));
    } else if (justStarted(sleep, Date.now())) {
      this._sheet = { kind: "sleep", entry: sleep, slider: true, back: this._elapsedMin(sleep), saving: false, error: null };
      this.requestUpdate();
    } else {
      void this._run("sleep", () => this.ctx!.ws("babylog/entry/update", { entry_id: sleep.id, end: this._nowLocal() }));
    }
  }

  /** Start a new session, or — if one of these kinds was stopped in the last minute — reopen it
   * (clear its end) so the Stop was undone and the same session continues. */
  _startOrContinue(kinds: string[], newKind: string): Promise<unknown> {
    const stopped = justStopped(this.day?.entries, kinds, Date.now());
    return stopped
      ? this.ctx!.ws("babylog/entry/update", { entry_id: stopped.id, end: null })
      : this.ctx!.ws("babylog/entry/add", { kind: newKind });
  }

  _elapsedMin(entry: Entry): number {
    return Math.max(0, Math.min(SLIDER_MAX_MIN, Math.round((Date.now() - ms(entry.at)) / 60000)));
  }

  async _openFeedSheet(feed: Entry): Promise<void> {
    const slider = justStarted(feed, Date.now()) && feed.kind === "bottle";
    this._sheet = {
      kind: "feed", entry: feed, amount: DEFAULT_AMOUNT, slider, back: slider ? this._elapsedMin(feed) : 0, saving: false, error: null,
    };
    this.requestUpdate();
    await this._loadAmounts();
    if (this._sheet?.kind === "feed" && this._amounts?.length) {
      this._sheet.amount = mode(this._amounts) ?? DEFAULT_AMOUNT;
      this.requestUpdate();
    }
  }

  async _loadAmounts(): Promise<void> {
    if (this._amounts) return;
    try {
      const res = await this.ctx!.ws<{ entries: Entry[] }>("babylog/entries", { kinds: ["bottle"], limit: 200 });
      const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
      this._amounts = res.entries.filter((e) => e.amount_ml != null && ms(e.at) >= cutoff).map((e) => e.amount_ml as number);
    } catch {
      this._amounts = [];
    }
  }

  async _saveFeed(withAmount: boolean): Promise<void> {
    const s = this._sheet;
    if (s?.kind !== "feed" || s.saving) return;
    s.saving = true;
    s.error = null;
    this.requestUpdate();
    const data: Record<string, unknown> = { entry_id: s.entry.id, end: this._nowLocal() };
    if (withAmount) data.amount_ml = s.amount;
    if (s.slider) data.at = this._nowLocal(-s.back * 60000);
    try {
      await this.ctx!.ws("babylog/entry/update", data);
      this._sheet = null;
      this._changed();
    } catch (err) {
      s.saving = false;
      s.error = errMsg(err);
    }
    this.requestUpdate();
  }

  async _stopSleep(): Promise<void> {
    const s = this._sheet;
    if (s?.kind !== "sleep" || s.saving) return;
    s.saving = true;
    s.error = null;
    this.requestUpdate();
    try {
      await this.ctx!.ws("babylog/entry/update", { entry_id: s.entry.id, end: this._nowLocal(), at: this._nowLocal(-s.back * 60000) });
      this._sheet = null;
      this._changed();
    } catch (err) {
      s.saving = false;
      s.error = errMsg(err);
    }
    this.requestUpdate();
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
    const bothSides = recent.wet && recent.pooped;
    await this._run(which, async () => {
      if (bothSides) await this.ctx!.ws("babylog/entry/update", { entry_id: recent.id, [key]: false });
      else await this.ctx!.ws("babylog/entry/delete", { entry_id: recent.id });
    });
    if (this._error) return;
    const undo = bothSides
      ? () => this._run(which, () => this.ctx!.ws("babylog/entry/update", { entry_id: recent.id, [key]: true }))
      : () => this._run(which, () => this.ctx!.ws("babylog/entry/add", { kind: "diaper", at: local(recent.at, this._tz), [key]: true, [other]: false }));
    this._showToast(`Cleared ${which === "wet" ? "wet" : "poopy"} diaper`, () => void undo());
  }

  _showToast(text: string, undo: () => void): void {
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toast = { text, undo };
    this._toastTimer = setTimeout(() => {
      this._toast = null;
      this.requestUpdate();
    }, TOAST_MS);
    this.requestUpdate();
  }
  _undo(): void {
    const t = this._toast;
    this._toast = null;
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this.requestUpdate();
    t?.undo();
  }

  // MARK: the amount field (drag ±10)

  _amount(delta: number): void {
    if (this._sheet?.kind !== "feed") return;
    this._sheet.amount = Math.max(0, Math.min(AMOUNT_MAX, this._sheet.amount + delta));
    this.requestUpdate();
  }
  _amountTo(value: number): void {
    if (this._sheet?.kind !== "feed") return;
    this._sheet.amount = Math.max(0, Math.min(AMOUNT_MAX, value));
    this.requestUpdate();
  }
  _dragStart(ev: PointerEvent): void {
    if (this._sheet?.kind !== "feed") return;
    (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
    this._drag = { startY: ev.clientY, startVal: this._sheet.amount };
  }
  _dragMove(ev: PointerEvent): void {
    if (!this._drag || this._sheet?.kind !== "feed") return;
    const steps = Math.round((this._drag.startY - ev.clientY) / 8); // up = more
    this._amountTo(this._drag.startVal + steps * AMOUNT_STEP);
  }
  _dragEnd(): void {
    this._drag = null;
  }
  _amountKey(ev: KeyboardEvent): void {
    if (ev.key === "ArrowUp") (ev.preventDefault(), this._amount(AMOUNT_STEP));
    else if (ev.key === "ArrowDown") (ev.preventDefault(), this._amount(-AMOUNT_STEP));
  }

  // MARK: render

  render(): TemplateResult | typeof nothing {
    if (!this.ctx || !this.day) return nothing;
    void this._tick; // read, so the ticker redraws the live timers
    // The stats show on every day (mobile), but Quick log only ever logs today, so the
    // title and the buttons appear only then (a past day shows the stats alone).
    const interactive = this.day.today;
    return html`
      ${interactive ? html`<div class="head"><h2>Quick log</h2></div>` : nothing}
      ${this._stats()}
      ${interactive
        ? html`<div class="grid">${this._feedBtn()}${this._sleepBtn()}${this._diaperBtn("wet")}${this._diaperBtn("poopy")}</div>`
        : nothing}
      ${this._error ? html`<div class="err">${this._error}</div>` : nothing}
      ${this._sheet ? this._sheetHtml(this._sheet) : nothing}
      ${this._toast ? this._toastHtml(this._toast) : nothing}
    `;
  }

  _stats(): TemplateResult {
    const d = this.day!;
    const s = d.summary, st = d.day;
    const today = d.today;
    const now = Date.now();
    const entries = d.entries ?? [];
    const sinceMin = (iso: string | null | undefined): number | null => (iso == null ? null : Math.max(0, Math.round((now - ms(iso)) / 60000)));
    // The big line is a prominent number with a small trailing unit, so "1h 20m ago" fits a
    // narrow 3-up tile without the number itself shrinking.
    type Big = { num: string; unit?: string };
    const agoBig = (iso: string | null | undefined): Big => {
      const min = sinceMin(iso);
      return min == null ? { num: "–" } : min < 1 ? { num: "just now" } : { num: hm(min), unit: "ago" };
    };
    // The muted total line carries the "of usual" % alongside the amount.
    const pct = (v: number | null): TemplateResult | typeof nothing =>
      v == null ? nothing : html` · <span class="p" style="color:${v > 100 ? "var(--c-ok)" : "var(--c-under)"}">${v}%</span>`;

    const lastFeed = entries.find((e) => FEED_KINDS.includes(e.kind));
    const sleepNow = this._runningSleep;
    const diapers = entries.filter((e) => e.kind === "diaper");

    // Time to the next of each: feed/sleep from the server forecast (feeds are
    // predicted through the night too), the diaper from today's own interval.
    const events = d.forecast?.events ?? [];
    const likelyMs = (e: { likely: string } | undefined): number | null => (e ? ms(e.likely) : null);
    const feedNext = toNext(likelyMs(events.find((e) => e.type === "feed")), now);
    const sleepNext = toNext(likelyMs(events.find((e) => e.type !== "feed")), now);
    const diaperNext = toNext(nextDiaperAt(diapers.map((e) => ms(e.at))), now);
    // Say what is coming, not just when: "hungry in ~40m", "wakes up in ~2h", …
    const phrase = (lead: string, due: string, n: string): string => (n === "–" ? "" : n === "due" ? due : `${lead} ${n}`);

    // On today each tile leads with how long ago the last one was, then what is next, then the
    // running total (small, muted). On a past day there is no "ago" or "next": the total leads.
    const feedBig: Big = today ? (this._runningFeed ? { num: "feeding", unit: "now" } : agoBig(lastFeed?.end ?? lastFeed?.at)) : { num: `${s.milk_ml} mL` };
    const feedSub = today ? html`${s.milk_ml} mL${pct(s.milk_pct)}` : `${s.feeds} feed${s.feeds === 1 ? "" : "s"}`;
    const sleepBig: Big = today
      ? (sleepNow ? { num: "asleep", unit: hm(sinceMin(sleepNow.at) ?? 0) } : agoBig(entries.find((e) => e.kind === "sleep")?.end))
      : { num: hm(st.sleep_min) };
    const sleepSub = today ? html`${hm(st.sleep_min)}${pct(s.sleep_pct)}` : `night ${hm(st.night_sleep_min)} · naps ${hm(st.day_sleep_min)}`;
    const diaperBig: Big = today ? agoBig(diapers[0]?.at) : { num: String(st.diapers) };
    const diaperSub = `${st.wet} wet · ${st.poopy} poopy`;
    const sleepPhrase = sleepNow ? phrase("wakes up in", "waking up", sleepNext) : phrase("sleeps in", "ready to sleep", sleepNext);

    // On today the "next" row is always rendered (empty when there is no estimate) and given a
    // fixed height, so every tile has the same rows at the same heights and their lines line up.
    const stat = (k: string, color: string, big: Big, next: string | null, sub: TemplateResult | string, fill: number | null) => html`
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

  _btn(
    kind: string,
    opts: { label: string; sub: string; variant?: "running" | "ghost"; live?: string; badge?: boolean; tag: string; onClick: () => void },
  ): TemplateResult {
    const cls = ["ql", kind, opts.variant ?? ""].filter(Boolean).join(" ");
    const useIcon = opts.variant === "ghost" ? mdiTrashCanOutline : KIND_ICON[kind];
    return html`<button class=${cls} ?disabled=${this._busy === opts.tag} @click=${opts.onClick}>
      ${opts.live ? html`<span class="live"><span class="dot"></span>${opts.live}</span>` : nothing}
      ${opts.badge ? html`<span class="badge">+ add</span>` : nothing}
      <span class="ic">${icon(useIcon)}</span>
      <span class="txt"><span class="lab">${opts.label}</span><span class="sub">${opts.sub}</span></span>
    </button>`;
  }

  _feedBtn(): TemplateResult {
    const feed = this._runningFeed;
    if (!feed) return this._btn("feed", { label: "Start feeding", sub: "logs a bottle", tag: "feed", onClick: () => this._feedTap() });
    const live = liveDur((Date.now() - ms(feed.at)) / 1000);
    return this._btn("feed", {
      label: "Stop feeding", sub: feed.kind === "bottle" ? "then enter amount" : "end the feed", variant: "running", live, tag: "feed",
      onClick: () => this._feedTap(),
    });
  }

  _sleepBtn(): TemplateResult {
    const sleep = this._runningSleep;
    if (!sleep) return this._btn("sleep", { label: "Start sleep", sub: "nap or bedtime", tag: "sleep", onClick: () => this._sleepTap() });
    const live = liveDur((Date.now() - ms(sleep.at)) / 1000);
    return this._btn("sleep", { label: "Stop sleep", sub: "wake up", variant: "running", live, tag: "sleep", onClick: () => this._sleepTap() });
  }

  _diaperBtn(which: "wet" | "poopy"): TemplateResult {
    const cls = which === "wet" ? "wet" : "poopy";
    const recent = this._recentDiaper;
    const action = diaperMode(recent, which);
    const name = which === "wet" ? "wet" : "poopy";
    const when = recent ? this._clock(recent.at) : "";
    if (action === "log")
      return this._btn(cls, { label: which === "wet" ? "Wet diaper" : "Poopy diaper", sub: "log now", tag: which, onClick: () => this._diaperTap(which) });
    if (action === "add")
      return this._btn(cls, { label: `Add ${name}`, sub: `to ${when} diaper`, tag: which, onClick: () => this._diaperTap(which) });
    return this._btn(cls, { label: `Clear ${name}`, sub: `undo ${when} diaper`, variant: "ghost", tag: which, onClick: () => this._diaperTap(which) });
  }

  _sheetHtml(s: Sheet): TemplateResult {
    const entry = s.entry;
    const started = this._clock(entry.at);
    const sub = s.kind === "feed" ? (s.slider ? "Bottle · started just now" : `Bottle · started ${started}`) : `Sleep · started ${started}`;
    return html`
      <div class="scrim" @click=${() => this._set({ _sheet: null })}></div>
      <div class="sheet" role="dialog" aria-modal="true">
        <div class="shead"><h3>${s.kind === "feed" ? "How much did he eat?" : "How long did he sleep?"}</h3>
          <button class="x" aria-label="Close" @click=${() => this._set({ _sheet: null })}>${icon(mdiClose)}</button></div>
        <p class="ssub">${sub}</p>
        ${s.kind === "feed" ? this._amountHtml(s) : nothing}
        ${s.slider ? this._sliderHtml(s) : nothing}
        ${s.error ? html`<div class="err">${s.error}</div>` : nothing}
        <div class="acts">
          ${s.kind === "feed"
            ? html`<ha-button class="btn" appearance="outlined" ?disabled=${s.saving} @click=${() => void this._saveFeed(false)}>Skip</ha-button>
                <ha-button class="btn primary save" ?loading=${s.saving} @click=${() => void this._saveFeed(true)}>Save feed</ha-button>`
            : html`<ha-button class="btn" appearance="outlined" ?disabled=${s.saving} @click=${() => this._set({ _sheet: null })}>Cancel</ha-button>
                <ha-button class="btn primary save" ?loading=${s.saving} @click=${() => void this._stopSleep()}>Stop sleep</ha-button>`}
        </div>
      </div>`;
  }

  _amountHtml(s: FeedSheet): TemplateResult {
    const picks = this._amounts?.length ? topValues(this._amounts, 4) : [];
    return html`
      <div class="amt">
        <button class="step" aria-label="Less" @click=${() => this._amount(-AMOUNT_STEP)}>▾</button>
        <span class="num" role="spinbutton" tabindex="0" aria-label="Amount in millilitres" aria-valuenow=${s.amount}
          @pointerdown=${(e: PointerEvent) => this._dragStart(e)} @pointermove=${(e: PointerEvent) => this._dragMove(e)}
          @pointerup=${() => this._dragEnd()} @pointercancel=${() => this._dragEnd()} @keydown=${(e: KeyboardEvent) => this._amountKey(e)}
        >${s.amount}<small>mL</small></span>
        <button class="step" aria-label="More" @click=${() => this._amount(AMOUNT_STEP)}>▴</button>
      </div>
      ${picks.length ? html`<div class="picks">${picks.map((v) => html`<button class="pick${v === s.amount ? " on" : ""}" @click=${() => this._amountTo(v)}>${v}</button>`)}</div>` : nothing}`;
  }

  _sliderHtml(s: Sheet): TemplateResult {
    const startAt = this._clock(new Date(Date.now() - s.back * 60000).toISOString());
    return html`<div class="slider">
      <div class="slabel"><span>How long did it last?</span><b>${s.back} min · started ${startAt}</b></div>
      <input type="range" min="0" max=${SLIDER_MAX_MIN} step="1" .value=${String(s.back)} aria-label="Minutes ago it started"
        @input=${(e: Event) => this._setBack(Number((e.target as HTMLInputElement).value))} />
      <div class="srange"><small>now</small><small>${SLIDER_MAX_MIN} min ago</small></div>
    </div>`;
  }
  _setBack(min: number): void {
    if (this._sheet) ((this._sheet.back = min), this.requestUpdate());
  }

  _toastHtml(t: { text: string }): TemplateResult {
    return html`<div class="toast"><span>${t.text}</span><button @click=${() => this._undo()}>Undo</button></div>`;
  }

  _set(patch: Record<string, unknown>): void {
    Object.assign(this, patch);
    this.requestUpdate();
  }

  static styles = [
    baseStyles,
    css`
      :host {
        display: block;
        box-sizing: border-box;
        /* Desktop: a card of its own (phones drop the chrome below). */
        background: var(--card-background-color);
        border: 1px solid var(--divider-color);
        border-radius: var(--ha-card-border-radius, 12px);
        padding: 16px;
        color: var(--primary-text-color);
        /* kept in step with common.ts C.* (the css tag cannot interpolate the string constants). */
        --c-bottle: #e8895f;
        --c-sleep: #a79ad9;
        --c-wet: #6cc5ad;
        --c-poopy: #c99e62;
        --c-ok: #4a9c7e;
        --c-under: #e8895f;
      }
      /* Desktop: a titled card with just the buttons (the stats live in the Day tab's side tiles). */
      .head {
        margin-bottom: 10px;
      }
      .stats {
        display: none;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 10px;
      }
      .ql {
        --tint: var(--c-bottle);
        position: relative;
        display: flex;
        align-items: center;
        gap: 14px;
        border: 2px solid transparent;
        border-radius: 16px;
        background: color-mix(in srgb, var(--tint) 13%, var(--card-background-color));
        padding: 14px 16px;
        min-height: 88px;
        text-align: left;
        cursor: pointer;
        color: var(--primary-text-color);
        font: inherit;
      }
      .ql:hover {
        background: color-mix(in srgb, var(--tint) 18%, var(--card-background-color));
      }
      .ql[disabled] {
        opacity: 0.6;
        cursor: default;
      }
      .ql.feed {
        --tint: var(--c-bottle);
      }
      .ql.sleep {
        --tint: var(--c-sleep);
      }
      .ql.wet {
        --tint: var(--c-wet);
      }
      .ql.poopy {
        --tint: var(--c-poopy);
      }
      .ql .ic {
        width: 50px;
        height: 50px;
        flex: none;
        border-radius: 50%;
        background: var(--tint);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .ql .ic svg {
        width: 28px;
        height: 28px;
        fill: #fff;
      }
      .ql .txt {
        display: flex;
        flex-direction: column;
        min-width: 0;
      }
      .ql .lab {
        font-size: 18px;
        font-weight: 600;
        line-height: 1.15;
      }
      .ql .sub {
        font-size: 13px;
        color: var(--secondary-text-color);
        margin-top: 3px;
      }
      .ql.running {
        border-color: var(--tint);
        background: color-mix(in srgb, var(--tint) 24%, var(--card-background-color));
      }
      .ql.running .live {
        position: absolute;
        top: 12px;
        right: 14px;
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 600;
        color: var(--tint);
        font-variant-numeric: tabular-nums;
      }
      .ql.running .live .dot {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: var(--tint);
      }
      .ql.ghost {
        background: var(--card-background-color);
        border-style: dashed;
        border-color: color-mix(in srgb, var(--tint) 45%, var(--divider-color));
      }
      .ql.ghost .ic {
        background: color-mix(in srgb, var(--tint) 20%, var(--card-background-color));
      }
      .ql.ghost .ic svg {
        fill: var(--tint);
      }
      .ql .badge {
        position: absolute;
        top: -8px;
        left: 40px;
        background: var(--tint);
        color: #fff;
        font-size: 11px;
        font-weight: 700;
        padding: 2px 8px;
        border-radius: 999px;
        border: 2px solid var(--card-background-color);
      }
      .err {
        color: var(--error-color, #db4437);
        font-size: 13px;
        margin-top: 8px;
      }
      /* stats tiles (phones) */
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
      /* bottom sheet */
      .scrim {
        position: fixed;
        inset: 0;
        z-index: 8;
        background: rgba(0, 0, 0, 0.34);
      }
      .sheet {
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: 9;
        margin: 0 auto;
        max-width: 460px;
        background: var(--card-background-color);
        border-top-left-radius: 22px;
        border-top-right-radius: 22px;
        box-shadow: 0 -12px 40px rgba(0, 0, 0, 0.22);
        padding: 18px 20px 24px;
      }
      .shead {
        display: flex;
        align-items: center;
      }
      .shead h3 {
        flex: 1;
        margin: 0;
        font-size: 18px;
        font-weight: 600;
      }
      .shead .x {
        border: 0;
        background: none;
        cursor: pointer;
        color: var(--secondary-text-color);
        padding: 4px;
      }
      .shead .x svg {
        width: 22px;
        height: 22px;
        fill: currentColor;
      }
      .ssub {
        margin: 2px 0 16px;
        font-size: 13px;
        color: var(--secondary-text-color);
      }
      .amt {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 14px;
        background: var(--secondary-background-color);
        border-radius: 12px;
        padding: 12px 16px;
      }
      .amt .step {
        border: 0;
        background: none;
        cursor: pointer;
        font-size: 22px;
        color: var(--secondary-text-color);
        line-height: 1;
        padding: 6px 10px;
      }
      .amt .num {
        font-size: 36px;
        font-weight: 700;
        cursor: ns-resize;
        touch-action: none;
        user-select: none;
        min-width: 120px;
        text-align: center;
        outline: none;
      }
      .amt .num small {
        font-size: 15px;
        font-weight: 500;
        color: var(--secondary-text-color);
        margin-left: 6px;
      }
      .amt .num:focus-visible {
        box-shadow: 0 0 0 2px var(--primary-color);
        border-radius: 8px;
      }
      .picks {
        display: flex;
        gap: 8px;
        margin-top: 12px;
        flex-wrap: wrap;
      }
      .pick {
        border: 1px solid var(--divider-color);
        background: var(--card-background-color);
        color: var(--primary-text-color);
        border-radius: 999px;
        padding: 7px 16px;
        font: inherit;
        font-size: 15px;
        cursor: pointer;
      }
      .pick.on {
        border-color: var(--c-bottle);
        background: color-mix(in srgb, var(--c-bottle) 16%, var(--card-background-color));
        font-weight: 600;
      }
      .slider {
        margin-top: 16px;
      }
      .slider .slabel {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        font-size: 13px;
      }
      .slider .slabel span {
        color: var(--secondary-text-color);
      }
      .slider input[type="range"] {
        width: 100%;
        margin: 12px 0 2px;
        accent-color: var(--c-bottle);
      }
      .srange {
        display: flex;
        justify-content: space-between;
      }
      .srange small {
        font-size: 11px;
        color: var(--secondary-text-color);
      }
      .acts {
        display: flex;
        gap: 10px;
        margin-top: 20px;
      }
      .acts .btn {
        flex: 1;
        --ha-button-height: 46px;
      }
      /* toast */
      .toast {
        position: fixed;
        left: 50%;
        bottom: 20px;
        transform: translateX(-50%);
        z-index: 10;
        display: flex;
        align-items: center;
        gap: 16px;
        background: #323232;
        color: #fff;
        border-radius: 10px;
        padding: 12px 16px;
        font-size: 14px;
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.3);
      }
      .toast button {
        border: 0;
        background: none;
        color: var(--c-wet);
        font: inherit;
        font-weight: 700;
        cursor: pointer;
        text-transform: uppercase;
        font-size: 13px;
      }
      /* Phones: no outer card, the stats show, two columns, no title. */
      @media (max-width: 870px) {
        :host {
          background: none;
          border: 0;
          border-radius: 0;
          padding: 0;
        }
        .head {
          display: none;
        }
        .stats {
          display: grid;
          grid-template-columns: 1fr 1fr 1fr;
          grid-auto-rows: 1fr; /* the three tiles share one row, same height */
          gap: 8px;
          margin-bottom: 12px;
        }
        .grid {
          grid-template-columns: 1fr 1fr;
          gap: 10px;
        }
        .ql {
          flex-direction: column;
          align-items: flex-start;
          justify-content: space-evenly;
          gap: 9px;
          min-height: 112px;
        }
      }
    `,
  ];
}

if (!customElements.get("junior-quicklog")) customElements.define("junior-quicklog", JuniorQuicklog);

declare global {
  interface HTMLElementTagNameMap {
    "junior-quicklog": JuniorQuicklog;
  }
}
