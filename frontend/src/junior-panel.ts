// Junior sidebar panel: the shell. It picks the baby (a list when there are several, straight to
// the baby when there is one), shows the tabs and keeps baby, tab and day in the URL:
//
//   /junior                              babies (or the only baby's Day)
//   /junior/<baby>/day[/<YYYY-MM-DD>]    Day (default today)
//   /junior/<baby>/rhythm | journal | statistics
//
// <baby> is a slug of the baby's name ("leon"; "-2" for a second baby of the same name); a link
// with the baby's id still works and is replaced by the slug.
//
// Each tab is its own module, babylog/<name>-tab.ts, defining <junior-<name>-tab> (a JuniorTab
// from babylog/common.ts), loaded when first shown. The shell gives it `ctx` and calls refresh()
// when the app synced (a babylog entity changed). Data comes from babylog's websocket commands
// (websocket_api.py). The ⚙ in the bar holds the baby's settings (babylog/baby/settings).
//
// Lit + TypeScript on the kit's KitPanel (hass, narrow, panel and route, firstHass()); the panel
// draws its own bar (back, the baby's name, settings) and tab strip instead of KitPanel's toolbar.

import { mdiChevronLeft, mdiChevronRight, mdiClose, mdiCog, mdiFormatSize } from "@mdi/js";
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";

import { KitPanel } from "./kit/kit-panel.js";
import { checkedOf } from "./kit/fields.js";
import "./kit/ha/adaptive-dialog.js";
import "./kit/ha/switch.js";
import "./kit/wa-icon.js";
import type { HomeAssistant } from "./kit/types.js";
import { baseStyles, day, dot, errMsg, ICON, icon, locOf, setTimeZone, sheetStyles, type Tint, today } from "./babylog/common.js";
import type { Baby, Ctx } from "./babylog/types.js";

export const TABS = [
  { id: "day", label: "Day" },
  { id: "rhythm", label: "Rhythm" },
  { id: "journal", label: "Journal" },
  { id: "statistics", label: "Statistics" },
] as const;
type TabId = (typeof TABS)[number]["id"];
const TAB_IDS = new Set<string>(TABS.map((t) => t.id));

/** Each tab's module and element, loaded when the tab is first shown. */
const TAB_MODULES: Record<TabId, () => Promise<unknown>> = {
  day: () => import("./babylog/day-tab.js"),
  rhythm: () => import("./babylog/rhythm-tab.js"),
  journal: () => import("./babylog/journal-tab.js"),
  statistics: () => import("./babylog/statistics-tab.js"),
};
const TAB_ELEMENTS: Record<TabId, () => HTMLElement> = {
  day: () => document.createElement("junior-day-tab"),
  rhythm: () => document.createElement("junior-rhythm-tab"),
  journal: () => document.createElement("junior-journal-tab"),
  statistics: () => document.createElement("junior-statistics-tab"),
};

interface TabElement extends HTMLElement {
  ctx?: Ctx;
  refresh?(): void;
}

/** "Léon Novak" -> "leon-novak". */
export const slugify = (name: string | null | undefined): string =>
  String(name ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** A unique slug per baby (in the order the babies come). */
export function withSlugs(babies: Omit<Baby, "slug">[]): Baby[] {
  const used = new Set<string>();
  return babies.map((b) => {
    const base = slugify(b.name) || "baby";
    let slug = base;
    for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
    used.add(slug);
    return { ...b, slug };
  });
}

/** Where the URL points: {key (the baby's slug or id), baby, babyId, tab, date}; missing parts null. */
export function parseRoute(path: string, babies: Baby[] | null) {
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  const [key = null, tab = null, date = null] = parts;
  const baby = (key && babies?.find((b) => b.slug === key || b.id === key)) || null;
  return {
    key,
    baby,
    babyId: baby?.id ?? null,
    tab: tab && TAB_IDS.has(tab) ? (tab as TabId) : null,
    date: /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? date : null,
  };
}

/** A panel path for a baby (by its slug). */
export const panelPath = (baby: Baby | null, tab: string | null, date: string | null = null): string =>
  [baby?.slug, tab, date].filter((x): x is string => !!x).map(encodeURIComponent).join("/");

type Hass = HomeAssistant & { entities?: Record<string, { entity_id: string; platform?: string }> };

export class JuniorPanel extends KitPanel {
  _babies: Baby[] | null = null;
  _loadError: string | null = null;
  _signature = "";
  _reload?: ReturnType<typeof setTimeout>;
  _tabEls: Partial<Record<TabId, TabElement>> = {};
  _loaded: Partial<Record<TabId, Promise<unknown>>> = {};
  _tabError: { tab: TabId; message: string } | null = null;
  _settingsOpen: string | null = null; // of this baby (its id), until they are out of sight
  _settingsLeaving = false; // on their way out
  _settingsError: string | null = null;
  _ctxKey = "";
  _ctxCache: Ctx | null = null;

  // MARK: Home Assistant

  protected firstHass(): void {
    this._signature = this._sig();
    void this._loadBabies();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      setTimeZone(this.hass.config?.time_zone);
      this.toggleAttribute("dark", !!this.hass.themes?.darkMode);
      // Reload when any babylog entity changed (i.e. the app synced).
      if (changed.get("hass")) {
        const sig = this._sig();
        if (sig !== this._signature) {
          this._signature = sig;
          clearTimeout(this._reload);
          this._reload = setTimeout(() => void this._synced(), 500);
        }
      }
    }
    if (this._settingsOpen && this._settingsOpen !== this._parse().babyId) this._settingsOpen = null; // left by Back
    super.willUpdate(changed);
  }

  /** The last update of every babylog entity. */
  _sig(): string {
    const hass = this.hass as Hass | undefined;
    return Object.values(hass?.entities ?? {})
      .filter((e) => e.platform === "babylog")
      .map((e) => hass?.states[e.entity_id]?.last_updated)
      .join("|");
  }

  get _lang(): string {
    return this.hass?.locale?.language ?? navigator.language;
  }

  // MARK: routing

  _parse() {
    return parseRoute(this.route?.path ?? "", this._babies);
  }

  _link(path: string) {
    return (ev: MouseEvent) => {
      ev.preventDefault();
      this.navigate(path);
    };
  }

  // MARK: data

  async ws<T>(type: string, data: Record<string, unknown> = {}): Promise<T> {
    return this.hass!.callWS<T>({ type, ...data });
  }

  async _loadBabies(): Promise<void> {
    try {
      this._babies = withSlugs((await this.ws<{ babies: Omit<Baby, "slug">[] }>("babylog/babies")).babies);
      this._loadError = null;
    } catch (err) {
      this._loadError = errMsg(err);
    }
    this.requestUpdate();
  }

  async _synced(): Promise<void> {
    await this._loadBabies();
    const { tab } = this._parse();
    if (tab) this._tabEls[tab]?.refresh?.();
  }

  async _saveSetting(key: string, value: boolean): Promise<void> {
    const { baby, babyId, tab } = this._parse();
    this._settingsError = null;
    try {
      await this.ws("babylog/baby/settings", { baby_id: babyId, [key]: value });
      await this._loadBabies();
      if (tab) this._tabEls[tab]?.refresh?.();
    } catch (err) {
      const error = errMsg(err);
      if (this._settingsOpen === babyId && !this._settingsLeaving) this._settingsError = error;
      else this.showToast({ text: `${baby?.name}: the setting was not saved. ${error}`, error: true });
    }
    this.requestUpdate();
  }

  /** What a tab gets: the baby, the day, the API and navigation. The same object while they stay
   * the same (a new one makes the tab reload when the baby or the day changed). */
  _ctx(): Ctx {
    const { baby, babyId, date } = this._parse();
    const day = date ?? today();
    const lang = this._lang;
    const key = [babyId, day, lang, this.narrow, this._babies?.length].map(String).join("|") + (baby ? JSON.stringify(baby) : "");
    if (this._ctxCache && key === this._ctxKey) return this._ctxCache;
    const panel = this;
    this._ctxKey = key;
    this._ctxCache = {
      get hass() {
        return panel.hass as Ctx["hass"];
      },
      lang,
      loc: locOf(lang),
      babyId,
      baby,
      babies: this._babies ?? [],
      date: day,
      ws: <T>(type: string, data: Record<string, unknown> = {}) => this.ws<T>(type, { baby_id: babyId, ...data }),
      open: (tab: string, d: string | null = null) => this.navigate(panelPath(baby, tab, d)),
      narrow: !!this.narrow,
    };
    return this._ctxCache;
  }

  /** The tab's element, its module loaded first. */
  async _tab(tab: TabId): Promise<TabElement> {
    if (!this._loaded[tab]) {
      this._loaded[tab] = TAB_MODULES[tab]().catch((err: unknown) => {
        delete this._loaded[tab];
        throw err;
      });
    }
    await this._loaded[tab];
    this._tabEls[tab] ??= TAB_ELEMENTS[tab]();
    return this._tabEls[tab];
  }

  // MARK: render

  protected updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    if (!this.route) return;
    const { key, baby, tab, date } = this._parse();
    const babies = this._babies;
    // Babies are known: pick the route.
    if (babies && babies.length === 1 && (!key || !baby)) return this.navigate(panelPath(babies[0], tab ?? "day", date), true);
    if (baby && (!tab || key !== baby.slug)) return this.navigate(panelPath(baby, tab ?? "day", date), true);
    if (baby && tab && !this._tabEls[tab] && this._tabError?.tab !== tab) {
      this._tab(tab).then(
        () => this.requestUpdate(),
        (err: unknown) => {
          this._tabError = { tab, message: errMsg(err) };
          this.requestUpdate();
        },
      );
    }
  }

  protected heading(): string {
    return this._parse().baby?.name ?? "Junior";
  }

  protected renderContent(): unknown {
    const { key, baby, tab } = this._parse();
    const babies = this._babies;
    if (this._loadError) return html`<div class="card msg">Couldn't load: ${this._loadError}</div>`;
    if (!babies) return html`<div class="card msg">Loading…</div>`;
    if (!babies.length) return html`<div class="card msg">No babies yet: sync from the Junior app first.</div>`;
    if (!key) return this._babyList(babies);
    if (!baby) return html`<div class="card msg">Unknown baby. <a href=${this.base} @click=${this._link("")}>All babies</a></div>`;
    if (!tab) return nothing;
    if (this._tabError?.tab === tab) return html`<div class="card msg">Couldn't load the ${tab} tab: ${this._tabError.message}</div>`;
    const el = this._tabEls[tab];
    if (!el) return nothing;
    el.ctx = this._ctx();
    return html`<div id="tab">${el}</div>`;
  }

  render() {
    const { baby, tab } = this._parse();
    const babies = this._babies;
    return html`
      <div class="toolbar">
        <ha-menu-button .hass=${this.hass} .narrow=${this.narrow}></ha-menu-button>
        ${baby && babies && babies.length > 1
          ? html`<a href=${this.base} class="back" title="All babies" @click=${this._link("")}><wa-icon .path=${mdiChevronLeft} label="All babies"></wa-icon></a>`
          : nothing}
        <div class="title">${this.heading()}</div>
        ${baby
          ? html`<ha-icon-button class="iconbtn gear" .path=${mdiCog} .label=${`${baby.name}: settings`}
              @click=${() => this._showSettings(baby.id)}></ha-icon-button>`
          : nothing}
      </div>
      ${baby && this._settingsOpen === baby.id ? this._settings(baby) : nothing}
      ${baby
        ? html`<nav class="tabs">${TABS.map((t) => {
            const path = panelPath(baby, t.id);
            return html`<a href="${this.base}/${path}" class=${t.id === tab ? "on" : ""} @click=${this._link(path)}>${t.label}</a>`;
          })}</nav>`
        : nothing}
      <div class="content">
        ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        ${this.renderContent()}
      </div>`;
  }

  _showSettings(babyId: string | null): void {
    this._settingsOpen = babyId;
    this._settingsLeaving = false;
    this._settingsError = null;
    this.requestUpdate();
  }

  _settings(baby: Baby): TemplateResult {
    const st = baby.settings ?? {};
    const row = (key: string, tint: Tint, path: string, name: string, about: string) => html`<label class="toggle-row">
      ${dot(tint, path)}<span class="what"><b>${name}</b><small>${about}</small></span>
      <ha-switch .checked=${st[key] !== false} data-setting=${key}
        @change=${(ev: Event) => void this._saveSetting(key, checkedOf(ev))}></ha-switch>
    </label>`;
    return html`<ha-adaptive-dialog id="settings" without-header .accessibleLabel=${`Settings for ${baby.name}`} open
      @wa-hide=${() => (this._settingsLeaving = true)} @closed=${() => this._showSettings(null)}>
      <div class="sheet">
        <div class="shead"><h3>Settings for ${baby.name}<span class="ssub">The same on everyone's screen</span></h3>
          <button class="x" aria-label="Close" data-dialog="close">${icon(mdiClose)}</button></div>
        ${row("breastfeeding", "feed", ICON.feeding, "Breastfeeding", "Offer left and right when adding a feed")}
        ${row("large_text", "sleep", mdiFormatSize, "Large text", "Bigger times, and on phones all text")}
        ${this._settingsError ? html`<div class="serr" role="alert">${this._settingsError}</div>` : nothing}
      </div></ha-adaptive-dialog>`;
  }

  _babyList(babies: Baby[]): TemplateResult {
    const lang = this._lang;
    const since = (d: string | null) =>
      d ? `Logged since ${day(d, lang, { day: "numeric", month: "long", year: "numeric" })}` : "Nothing logged yet";
    const tints: Tint[] = ["feed", "wet", "sleep", "photo"];
    return html`<div class="babies">${babies.map((b, i) => {
      const path = panelPath(b, "day");
      return html`<a class="baby" href="${this.base}/${path}" @click=${this._link(path)}>
        <div class="card"><span class="dot t-${tints[i % tints.length]}">${[...b.name.trim()][0] ?? "?"}</span>
          <div class="what"><div class="bname">${b.name}</div><div class="bsub">${since(b.first_day)}</div></div>${icon(mdiChevronRight)}</div></a>`;
    })}</div>`;
  }

  static styles = [
    baseStyles,
    sheetStyles,
    css`
      /* The palette as text (t-<name> in common.ts), for every tab below. */
      :host {
        --junior-feed-text: #a94d24;
        --junior-sleep-text: #5f50a8;
        --junior-wet-text: #23745f;
        --junior-poopy-text: #7c581f;
        --junior-note-text: #6b5a10;
        --junior-photo-text: #2b659b;
      }
      :host([dark]) {
        --junior-feed-text: #f0a582;
        --junior-sleep-text: #bdb2ea;
        --junior-wet-text: #85d6c0;
        --junior-poopy-text: #dcb57e;
        --junior-note-text: #e9cf6f;
        --junior-photo-text: #9cc6ec;
      }
      :host {
        min-height: 100vh;
        background: var(--primary-background-color);
        font-family: var(--paper-font-body1_-_font-family, inherit);
        position: relative;
      }
      /* Phones: toasts at the top, where they cover neither the quick log nor the entry sheet's Save. */
      :host([narrow]) {
        --kit-toast-top: calc(8px + var(--safe-area-inset-top, env(safe-area-inset-top, 0px)));
      }
      .toolbar {
        display: flex;
        align-items: center;
        gap: 4px;
        height: var(--header-height, 56px);
        padding: 0 12px;
        box-sizing: border-box;
        background: var(--app-header-background-color);
        color: var(--app-header-text-color, white);
        border-bottom: var(--app-header-border-bottom, none);
      }
      .title {
        font-size: 20px;
        flex: 1;
        margin-left: 4px;
      }
      .gear {
        --icon-button-size: 40px;
        color: inherit;
      }
      .back {
        color: inherit;
        text-decoration: none;
        display: inline-flex;
        align-items: center;
        font-size: 28px;
        line-height: 1;
        padding: 0 2px;
      }
      .toggle-row {
        display: flex;
        align-items: center;
        gap: 12px;
        cursor: pointer;
      }
      .what {
        flex: 1;
        min-width: 0;
      }
      .toggle-row b {
        display: block;
        font-size: 16px;
        font-weight: 400;
      }
      .toggle-row small {
        color: var(--secondary-text-color);
        font-size: 14px;
      }
      .serr {
        color: var(--error-color, #db4437);
        font-size: 13px;
        margin-top: 8px;
      }
      .tabs {
        display: flex;
        gap: 4px;
        overflow-x: auto;
        padding: 0 12px;
        background: var(--app-header-background-color);
        border-bottom: 1px solid var(--divider-color);
        scrollbar-width: none;
      }
      .tabs a {
        color: var(--app-header-text-color, white);
        opacity: 0.75;
        text-decoration: none;
        padding: 10px 14px;
        font-size: 14px;
        border-bottom: 2px solid transparent;
        white-space: nowrap;
      }
      .tabs a.on {
        opacity: 1;
        border-bottom-color: var(--app-header-text-color, white);
        font-weight: 500;
      }
      .content {
        max-width: 1280px;
        margin: 0 auto;
        padding: 16px;
        box-sizing: border-box;
      }
      .error {
        color: var(--error-color);
      }
      .babies {
        display: grid;
        gap: 8px;
        max-width: 640px;
        margin: 0 auto;
      }
      .baby {
        text-decoration: none;
        color: inherit;
      }
      .baby .card {
        display: flex;
        align-items: center;
        gap: 14px;
        padding: 14px 12px;
      }
      .baby .card:hover {
        background: var(--secondary-background-color);
      }
      .baby .dot {
        width: 52px;
        height: 52px;
        font-size: 22px;
        font-weight: 500;
      }
      .bname {
        font-size: 20px;
        font-weight: 500;
      }
      .bsub {
        color: var(--secondary-text-color);
        font-size: 14px;
      }
      @media (max-width: 480px) {
        .content {
          padding: 10px;
        }
      }
    `,
  ];
}

if (!customElements.get("junior-panel")) customElements.define("junior-panel", JuniorPanel);

declare global {
  interface HTMLElementTagNameMap {
    "junior-panel": JuniorPanel;
  }
}
