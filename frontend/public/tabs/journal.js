// Journal tab: entries newest first, grouped by day, with an add box on top and
// filter chips: notes and photos by default, or all entries, or one kind. Infinite scroll to
// the oldest entry. Drawing, adding, editing and deleting are the
// <junior-journal> component's (../journal.js); this tab pages through
// babylog/entries (pages of 50, `next` cursor) and reloads after a change.

import { BASE_STYLE, C, JuniorTab, esc } from "../common.js";
import "../journal.js";

const PAGE = 50;
const FILTERS = [
  { id: "journal", label: "Notes & photos", kinds: ["comment", "photo"], color: C.note },
  { id: "all", label: "All", kinds: null },
  { id: "notes", label: "Notes", kinds: ["comment"], color: C.note },
  { id: "sleep", label: "Sleep", kinds: ["sleep"], color: C.sleep },
  { id: "feeds", label: "Feeds", kinds: ["feeding", "bottle"], color: C.bottle },
  { id: "diapers", label: "Diapers", kinds: ["diaper"], color: C.wet },
  { id: "photos", label: "Photos", kinds: ["photo"], color: "#6fa8dc" },
];
let FILTER = "journal"; // notes and photos first; kept while the panel is open

class JournalTab extends JuniorTab {
  constructor() {
    super();
    this.shadowRoot.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-act=retry]")) this._entries ? this._fetchMore() : this.load();
      const f = ev.target.closest("[data-filter]");
      if (f && f.dataset.filter !== FILTER) {
        FILTER = f.dataset.filter;
        this.load();
      }
    });
    this.shadowRoot.addEventListener("journal-changed", () => this.refresh());
  }

  connectedCallback() {
    this._observe();
  }

  disconnectedCallback() {
    this._observer?.disconnect();
  }

  // MARK: data

  load() {
    this._gen = (this._gen ?? 0) + 1;
    this._entries = null;
    this._next = null;
    this._error = null;
    this._moreError = null;
    this._loading = false;
    this._shell();
    this._fetchFirst();
  }

  /** The app synced or an entry changed: reload as many entries as are shown (up to 100). */
  refresh() {
    if (!this._entries) return this.load();
    this._fetchFirst(Math.min(100, Math.max(PAGE, this._entries.length)));
  }

  get _kinds() {
    const kinds = FILTERS.find((f) => f.id === FILTER)?.kinds;
    return kinds ? { kinds } : {};
  }

  async _fetchFirst(limit = PAGE) {
    const gen = this._gen;
    try {
      const res = await this.ctx.ws("babylog/entries", { limit, ...this._kinds });
      if (gen !== this._gen) return;
      this._entries = res.entries;
      this._next = res.next;
      this._error = null;
    } catch (err) {
      if (gen !== this._gen) return;
      if (!this._entries) this._error = err.message ?? String(err);
    }
    this._update();
  }

  async _fetchMore() {
    if (this._loading || !this._next || !this._entries) return;
    const gen = this._gen;
    this._loading = true;
    this._moreError = null;
    try {
      const res = await this.ctx.ws("babylog/entries", { before: this._next, limit: PAGE, ...this._kinds });
      if (gen !== this._gen) return;
      const seen = new Set(this._entries.map((e) => e.id));
      this._entries = this._entries.concat(res.entries.filter((e) => !seen.has(e.id)));
      this._next = res.next;
    } catch (err) {
      if (gen !== this._gen) return;
      this._moreError = err.message ?? String(err);
    } finally {
      if (gen === this._gen) this._loading = false;
    }
    if (gen === this._gen) this._update();
  }

  // MARK: render

  _shell() {
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}${STYLE}</style>
      <ha-card class="journal">
        <div class="head"><h2>Journal</h2>
          <div class="filters">${FILTERS.map((f) => `<button class="filter${f.id === FILTER ? " on" : ""}" data-filter="${f.id}" style="--c:${f.color ?? "var(--primary-color)"}">${f.color ? "<i></i>" : ""}${f.label}</button>`).join("")}</div>
        </div>
        <junior-journal></junior-journal>
        <div class="foot"></div>
      </ha-card>`;
    this._update();
  }

  _update() {
    const list = this.shadowRoot.querySelector("junior-journal");
    const foot = this.shadowRoot.querySelector(".foot");
    if (!list || !foot) return;
    list.ctx = this.ctx;
    list.options = {
      add: true,
      groups: true,
      link: true,
      empty: this._entries
        ? FILTER === "all"
          ? "Nothing logged yet. Add the first entry above, or log in the Junior app."
          : FILTER === "journal"
            ? "No notes or photos yet. Write one above, or drop photos here."
            : "Nothing of this kind logged yet."
        : "",
    };
    list.entries = this._entries ?? [];
    if (this._error) foot.innerHTML = `<span class="err">Couldn't load the journal: ${esc(this._error)}</span> <button class="link" data-act="retry">Retry</button>`;
    else if (!this._entries) foot.innerHTML = `<span class="spinner"></span>`;
    else if (this._moreError) foot.innerHTML = `<span class="err">Couldn't load more: ${esc(this._moreError)}</span> <button class="link" data-act="retry">Retry</button>`;
    else if (this._next) foot.innerHTML = `<span class="spinner sentinel"></span>`;
    else foot.innerHTML = this._entries.length ? `<span class="end">The start of the log</span>` : "";
    this._observe();
  }

  _observe() {
    const sentinel = this.shadowRoot.querySelector(".sentinel");
    if (!sentinel || !this.isConnected) return;
    this._observer ??= new IntersectionObserver((items) => {
      if (items.some((i) => i.isIntersecting)) this._fetchMore();
    }, { rootMargin: "600px 0px" });
    // Re-observing reports the current state again, so a sentinel that stays in view loads the next page.
    this._observer.disconnect();
    this._observer.observe(sentinel);
  }
}

const STYLE = `
  .journal { max-width:760px; margin:0 auto; padding:16px 20px 8px; }
  .filters { display:flex; flex-wrap:wrap; gap:6px; }
  .filter { display:inline-flex; align-items:center; gap:6px; border:1px solid var(--divider-color); background:none; color:var(--primary-text-color);
    font:inherit; font-size:13px; border-radius:16px; padding:3px 11px; cursor:pointer; }
  .filter i { width:8px; height:8px; border-radius:50%; background:var(--c); }
  .filter.on { border-color:var(--c); background:color-mix(in srgb, var(--c) 16%, transparent); font-weight:500; }
  .foot { text-align:center; padding:8px 0 12px; font-size:13px; color:var(--secondary-text-color); min-height:20px; }
  .end::before, .end::after { content:"—"; margin:0 8px; opacity:.5; }
  .err { color:var(--error-color, #db4437); }
  @media (max-width: 480px) { .journal { padding:12px 12px 6px; } }
`;

if (!customElements.get("junior-journal-tab")) customElements.define("junior-journal-tab", JournalTab);
