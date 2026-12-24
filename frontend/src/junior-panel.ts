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

import { mdiChevronLeft, mdiCog } from "@mdi/js";
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";

import { KitPanel } from "./kit/kit-panel.js";
import { checkedOf } from "./kit/fields.js";
import "./kit/ha/switch.js";
import "./kit/wa-icon.js";
import type { HomeAssistant } from "./kit/types.js";
import { baseStyles, day, errMsg, locOf, setTimeZone, today } from "./babylog/common.js";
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
  _settingsOpen = false;
  _settingsError: string | null = null;
  _ctxKey = "";
  _ctxCache: Ctx | null = null;

  constructor() {
    super();
    // A click outside the settings closes them.
    this.addEventListener("click", (ev) => {
      if (!this._settingsOpen) return;
      const path = ev.composedPath() as Element[];
      if (path.some((el) => el.id === "settings" || el.classList?.contains("gear"))) return;
      this._settingsOpen = false;
      this.requestUpdate();
    });
  }

  // MARK: Home Assistant

  protected firstHass(): void {
    this._signature = this._sig();
    void this._loadBabies();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("hass") && this.hass) {
      setTimeZone(this.hass.config?.time_zone);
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

  get _base(): string {
    return this.route?.prefix ?? `/${this.panel?.url_path ?? "junior"}`;
  }

  _parse() {
    return parseRoute(this.route?.path ?? "", this._babies);
  }

  /** Go to a panel path ("" = babies, "<baby>/<tab>[/<date>]"); `replace` keeps the history entry. */
  navigate(path: string, replace = false): void {
    const url = `${this._base}${path ? `/${path}` : ""}`;
    if (url === location.pathname) return;
    history[replace ? "replaceState" : "pushState"](null, "", url);
    window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace } }));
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
    const { babyId, tab } = this._parse();
    this._settingsError = null;
    try {
      await this.ws("babylog/baby/settings", { baby_id: babyId, [key]: value });
      await this._loadBabies();
      if (tab) this._tabEls[tab]?.refresh?.();
    } catch (err) {
      this._settingsError = errMsg(err);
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
    if (!baby) return html`<div class="card msg">Unknown baby. <a href=${this._base} @click=${this._link("")}>All babies</a></div>`;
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
          ? html`<a href=${this._base} class="back" title="All babies" @click=${this._link("")}><wa-icon .path=${mdiChevronLeft} label="All babies"></wa-icon></a>`
          : nothing}
        <div class="title">${this.heading()}</div>
        ${baby
          ? html`<ha-icon-button class="iconbtn gear" .path=${mdiCog} .label=${`${baby.name}: settings`}
              @click=${() => {
                this._settingsOpen = !this._settingsOpen;
                this.requestUpdate();
              }}></ha-icon-button>`
          : nothing}
      </div>
      ${this._settingsOpen && baby ? this._settings(baby) : nothing}
      ${baby
        ? html`<nav class="tabs">${TABS.map((t) => {
            const path = panelPath(baby, t.id);
            return html`<a href="${this._base}/${path}" class=${t.id === tab ? "on" : ""} @click=${this._link(path)}>${t.label}</a>`;
          })}</nav>`
        : nothing}
      <div class="content">
        ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        ${this.renderContent()}
      </div>`;
  }

  _settings(baby: Baby): TemplateResult {
    const st = baby.settings ?? {};
    return html`<div id="settings" class="settings">
      <div class="shead">${baby.name}</div>
      <label class="toggle-row">
        <span><b>Breastfeeding</b><small>Offer breast feeds (left / right) when adding entries</small></span>
        <ha-switch .checked=${st.breastfeeding !== false} data-setting="breastfeeding"
          @change=${(ev: Event) => void this._saveSetting("breastfeeding", checkedOf(ev))}></ha-switch>
      </label>
      ${this._settingsError ? html`<div class="serr">${this._settingsError}</div>` : nothing}
    </div>`;
  }

  _babyList(babies: Baby[]): TemplateResult {
    const lang = this._lang;
    const since = (d: string | null) =>
      d ? `Logged since ${day(d, lang, { day: "numeric", month: "long", year: "numeric" })}` : "Nothing logged yet";
    return html`<div class="babies">${babies.map((b) => {
      const path = panelPath(b, "day");
      return html`<a class="baby" href="${this._base}/${path}" @click=${this._link(path)}>
        <div class="card"><div class="bname">${b.name}</div><div class="bsub">${since(b.first_day)}</div></div></a>`;
    })}</div>`;
  }

  static styles = [
    baseStyles,
    css`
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
      .settings {
        position: absolute;
        right: 12px;
        top: calc(var(--header-height, 56px) - 4px);
        z-index: 10;
        width: 300px;
        max-width: calc(100vw - 24px);
        box-sizing: border-box;
        padding: 12px 14px;
        background: var(--card-background-color);
        color: var(--primary-text-color);
        border: 1px solid var(--divider-color);
        border-radius: 12px;
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18);
      }
      .shead {
        font-weight: 500;
        margin-bottom: 8px;
      }
      .toggle-row {
        display: flex;
        align-items: center;
        gap: 12px;
        cursor: pointer;
      }
      .toggle-row span {
        display: flex;
        flex-direction: column;
        flex: 1;
      }
      .toggle-row small {
        color: var(--secondary-text-color);
        font-size: 12px;
        margin-top: 2px;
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
        grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
        gap: 16px;
      }
      .baby {
        text-decoration: none;
        color: inherit;
      }
      .baby .card:hover {
        background: var(--secondary-background-color);
      }
      .bname {
        font-size: 20px;
        font-weight: 500;
      }
      .bsub {
        color: var(--secondary-text-color);
        font-size: 13px;
        margin-top: 4px;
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
