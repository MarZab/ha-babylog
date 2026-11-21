// Junior sidebar panel: the shell. It picks the baby (a list when there are
// several, straight to the baby when there is one), shows the tabs and keeps
// baby, tab and day in the URL:
//
//   /junior                              babies (or the only baby's Day)
//   /junior/<baby>/day[/<YYYY-MM-DD>]    Day (default today)
//   /junior/<baby>/rhythm | journal | statistics
//
// <baby> is a slug of the baby's name ("leon"; "-2" for a second baby of the
// same name); a link with the baby's id still works and is replaced by the slug.
//
// Each tab is its own module, tabs/<name>.js, defining <junior-<name>-tab>
// (a JuniorTab from common.js). The shell gives it `ctx` and calls refresh()
// when the app synced. Data comes from babylog's websocket commands
// (websocket_api.py). Plain web components, no build step.

import { BASE_STYLE, esc, setTimeZone, today } from "./common.js";

export const TABS = [
  { id: "day", label: "Day" },
  { id: "rhythm", label: "Rhythm" },
  { id: "journal", label: "Journal" },
  { id: "statistics", label: "Statistics" },
];
const TAB_IDS = new Set(TABS.map((t) => t.id));

/** "Léon Novak" -> "leon-novak". */
const slugify = (name) =>
  String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** A unique slug per baby (in the order the babies come). */
function withSlugs(babies) {
  const used = new Set();
  return babies.map((b) => {
    const base = slugify(b.name) || "baby";
    let slug = base;
    for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
    used.add(slug);
    return { ...b, slug };
  });
}

class JuniorPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._babies = null;
    this._error = null;
    this._signature = "";
    this._tabEls = {};
    this._loaded = {};
    this.shadowRoot.addEventListener("click", (ev) => this._onClick(ev));
    this.shadowRoot.addEventListener("change", (ev) => {
      if (ev.target.dataset.setting) this._saveSetting(ev.target.dataset.setting, ev.target.checked);
    });
    this._settingsOpen = false;
  }

  // MARK: baby settings

  async _saveSetting(key, value) {
    const { babyId, tab } = this._parse();
    this._settingsError = null;
    try {
      await this.ws("babylog/baby/settings", { baby_id: babyId, [key]: value });
      await this._loadBabies();
      this._tabEls[tab]?.refresh?.();
    } catch (err) {
      this._settingsError = err.message ?? String(err);
    }
    this._renderSettings();
  }

  _renderSettings() {
    const box = this.shadowRoot.getElementById("settings");
    if (!box) return;
    const { baby } = this._parse();
    box.hidden = !this._settingsOpen || !baby;
    if (box.hidden) return;
    const st = baby.settings ?? {};
    box.innerHTML = `<div class="shead">${esc(baby.name)}</div>
      <label class="toggle-row"><span><b>Breastfeeding</b><small>Offer breast feeds (left / right) when adding entries</small></span>
        <input type="checkbox" data-setting="breastfeeding" ${st.breastfeeding !== false ? "checked" : ""}></label>
      ${this._settingsError ? `<div class="serr">${esc(this._settingsError)}</div>` : ""}`;
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    setTimeZone(hass.config?.time_zone);
    const menu = this.shadowRoot.querySelector("ha-menu-button");
    if (menu) menu.hass = hass;
    for (const el of Object.values(this._tabEls)) if (el.ctx) el.ctx = this._ctx();
    // Reload when any babylog entity changed (i.e. the app synced).
    const sig = Object.values(hass.entities ?? {})
      .filter((e) => e.platform === "babylog")
      .map((e) => hass.states[e.entity_id]?.last_updated)
      .join("|");
    if (first) {
      this._signature = sig;
      this._loadBabies();
    } else if (sig !== this._signature) {
      this._signature = sig;
      clearTimeout(this._reload);
      this._reload = setTimeout(() => this._synced(), 500);
    }
  }

  set narrow(narrow) {
    this._narrow = narrow;
    const menu = this.shadowRoot.querySelector("ha-menu-button");
    if (menu) menu.narrow = narrow;
  }

  set route(route) {
    this._route = route;
    this._render();
  }

  set panel(panel) {
    this._panel = panel;
  }

  // MARK: routing

  get _base() {
    return this._route?.prefix ?? `/${this._panel?.url_path ?? "junior"}`;
  }

  /** {key (the baby's slug or id), baby, babyId, tab, date} from the URL; missing parts are null. */
  _parse() {
    const parts = (this._route?.path ?? "").split("/").filter(Boolean).map(decodeURIComponent);
    const [key = null, tab = null, date = null] = parts;
    const baby = (key && this._babies?.find((b) => b.slug === key || b.id === key)) || null;
    return {
      key,
      baby,
      babyId: baby?.id ?? null,
      tab: TAB_IDS.has(tab) ? tab : null,
      date: /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? date : null,
    };
  }

  /** Go to a panel path ("" = babies, "<baby>/<tab>[/<date>]"); `replace` keeps the history entry. */
  navigate(path, replace = false) {
    const url = `${this._base}${path ? `/${path}` : ""}`;
    if (url === location.pathname) return;
    history[replace ? "replaceState" : "pushState"](null, "", url);
    window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace } }));
  }

  /** A panel path for a baby (by its slug). */
  _path(baby, tab, date = null) {
    return [baby?.slug, tab, date].filter(Boolean).map(encodeURIComponent).join("/");
  }

  // MARK: data

  async ws(type, data = {}) {
    return this._hass.callWS({ type, ...data });
  }

  async _loadBabies() {
    try {
      this._babies = withSlugs((await this.ws("babylog/babies")).babies);
      this._error = null;
    } catch (err) {
      this._error = err.message ?? String(err);
    }
    this._render();
  }

  async _synced() {
    await this._loadBabies();
    const { tab } = this._parse();
    this._tabEls[tab]?.refresh?.();
  }

  /** What a tab gets: the baby, the day, the API and navigation. */
  _ctx() {
    const { baby, babyId, date } = this._parse();
    return {
      hass: this._hass,
      lang: this._hass?.locale?.language ?? navigator.language,
      babyId,
      baby,
      babies: this._babies ?? [],
      date: date ?? today(),
      ws: (type, data = {}) => this.ws(type, { baby_id: babyId, ...data }),
      /** Open a tab of this baby, e.g. open("day", "2026-11-03"). */
      open: (tab, day = null) => this.navigate(this._path(baby, tab, day)),
      narrow: !!this._narrow,
    };
  }

  // MARK: render

  _onClick(ev) {
    if (ev.target.closest("[data-settings]")) {
      this._settingsOpen = !this._settingsOpen;
      return this._renderSettings();
    }
    if (this._settingsOpen && !ev.target.closest("#settings")) {
      this._settingsOpen = false;
      this._renderSettings();
    }
    const el = ev.target.closest("[data-nav]");
    if (!el) return;
    ev.preventDefault();
    this.navigate(el.dataset.nav);
  }

  async _tab(tab) {
    if (!this._loaded[tab]) {
      this._loaded[tab] = import(`./tabs/${tab}.js`).catch((err) => {
        delete this._loaded[tab];
        throw err;
      });
    }
    await this._loaded[tab];
    if (!this._tabEls[tab]) this._tabEls[tab] = document.createElement(`junior-${tab}-tab`);
    return this._tabEls[tab];
  }

  _render() {
    if (!this._route) return;
    const { key, baby, babyId, tab, date } = this._parse();
    const babies = this._babies;

    // Babies are known: pick the route.
    if (babies && babies.length === 1 && (!key || !baby)) return this.navigate(this._path(babies[0], tab ?? "day", date), true);
    if (baby && (!tab || key !== baby.slug)) return this.navigate(this._path(baby, tab ?? "day", date), true);

    const title = baby ? baby.name : "Junior";
    const back = baby && babies.length > 1 ? `<a href="${this._base}" data-nav="" class="back" title="All babies">‹</a>` : "";
    let body;
    if (this._error) body = `<ha-card class="msg">Couldn't load: ${esc(this._error)}</ha-card>`;
    else if (!babies) body = `<ha-card class="msg">Loading…</ha-card>`;
    else if (!babies.length) body = `<ha-card class="msg">No babies yet: sync from the Junior app first.</ha-card>`;
    else if (!key) body = this._babyList(babies);
    else if (!baby) body = `<ha-card class="msg">Unknown baby. <a href="${this._base}" data-nav="">All babies</a></ha-card>`;
    else body = `<div id="tab"></div>`;

    const tabs = baby
      ? `<nav class="tabs">${TABS.map(
          (t) =>
            `<a href="${this._base}/${this._path(baby, t.id)}" data-nav="${this._path(baby, t.id)}" class="${t.id === tab ? "on" : ""}">${t.label}</a>`,
        ).join("")}</nav>`
      : "";
    const sig = `${this._error}|${!!babies}|${babies?.length}|${babyId}|${tab}|${baby?.name}`;
    if (sig !== this._key) {
      this._key = sig;
      this.shadowRoot.innerHTML = `
        <style>${BASE_STYLE}${STYLE}</style>
        <div class="toolbar">
          <ha-menu-button></ha-menu-button>
          ${back}
          <div class="title">${esc(title)}</div>
          ${baby ? `<button class="gear" data-settings title="${esc(baby.name)}: settings" aria-label="Settings">⚙</button>` : ""}
        </div>
        <div id="settings" class="settings" hidden></div>
        ${tabs}
        <div class="content">${body}</div>`;
      this._renderSettings();
      const menu = this.shadowRoot.querySelector("ha-menu-button");
      if (menu) {
        menu.hass = this._hass;
        menu.narrow = this._narrow;
      }
    }
    if (baby && tab) this._showTab(tab);
  }

  async _showTab(tab) {
    const holder = this.shadowRoot.getElementById("tab");
    if (!holder) return;
    let el;
    try {
      el = await this._tab(tab);
    } catch (err) {
      holder.innerHTML = `<ha-card class="msg">Couldn't load the ${esc(tab)} tab: ${esc(err.message ?? err)}</ha-card>`;
      return;
    }
    if (this._parse().tab !== tab) return; // navigated away meanwhile
    if (el.parentNode !== holder) holder.replaceChildren(el);
    el.ctx = this._ctx();
  }

  _babyList(babies) {
    const lang = this._hass?.locale?.language ?? navigator.language;
    const since = (d) => (d ? `Logged since ${new Date(`${d}T12:00`).toLocaleDateString(lang, { day: "numeric", month: "long", year: "numeric" })}` : "Nothing logged yet");
    return `<div class="babies">${babies
      .map(
        (b) => `<a class="baby" href="${this._base}/${this._path(b, "day")}" data-nav="${this._path(b, "day")}">
          <ha-card><div class="bname">${esc(b.name)}</div><div class="bsub">${esc(since(b.first_day))}</div></ha-card></a>`,
      )
      .join("")}</div>`;
  }
}

const STYLE = `
  :host { min-height:100vh; background:var(--primary-background-color); font-family: var(--paper-font-body1_-_font-family, inherit); }
  .toolbar { display:flex; align-items:center; gap:4px; height:var(--header-height,56px); padding:0 12px; box-sizing:border-box;
    background:var(--app-header-background-color); color:var(--app-header-text-color, white); border-bottom:var(--app-header-border-bottom, none); }
  .title { font-size:20px; flex:1; margin-left:4px; }
  .gear { border:0; background:none; color:inherit; font-size:22px; line-height:1; cursor:pointer; width:40px; height:40px; border-radius:50%; }
  .gear:hover { background:rgba(127,127,127,.15); }
  .settings { position:absolute; right:12px; top:calc(var(--header-height,56px) - 4px); z-index:10; width:300px; max-width:calc(100vw - 24px);
    box-sizing:border-box; padding:12px 14px; background:var(--card-background-color); color:var(--primary-text-color);
    border:1px solid var(--divider-color); border-radius:12px; box-shadow:0 8px 28px rgba(0,0,0,.18); }
  .settings[hidden] { display:none; }
  .shead { font-weight:500; margin-bottom:8px; }
  .toggle-row { display:flex; align-items:center; gap:12px; cursor:pointer; }
  .toggle-row span { display:flex; flex-direction:column; flex:1; }
  .toggle-row small { color:var(--secondary-text-color); font-size:12px; margin-top:2px; }
  .toggle-row input { width:20px; height:20px; accent-color:var(--primary-color); }
  .serr { color:var(--error-color, #db4437); font-size:13px; margin-top:8px; }
  :host { position:relative; }
  .back { color:inherit; text-decoration:none; font-size:28px; line-height:1; padding:0 8px; }
  .tabs { display:flex; gap:4px; overflow-x:auto; padding:0 12px; background:var(--app-header-background-color);
    border-bottom:1px solid var(--divider-color); scrollbar-width:none; }
  .tabs a { color:var(--app-header-text-color, white); opacity:.75; text-decoration:none; padding:10px 14px; font-size:14px;
    border-bottom:2px solid transparent; white-space:nowrap; }
  .tabs a.on { opacity:1; border-bottom-color:var(--app-header-text-color, white); font-weight:500; }
  .content { max-width:1280px; margin:0 auto; padding:16px; box-sizing:border-box; }
  .babies { display:grid; grid-template-columns:repeat(auto-fill, minmax(240px, 1fr)); gap:16px; }
  .baby { text-decoration:none; color:inherit; }
  .baby ha-card:hover { background:var(--secondary-background-color); }
  .bname { font-size:20px; font-weight:500; }
  .bsub { color:var(--secondary-text-color); font-size:13px; margin-top:4px; }
  @media (max-width: 480px) { .content { padding:10px; } }
`;

if (!customElements.get("junior-panel")) customElements.define("junior-panel", JuniorPanel);
