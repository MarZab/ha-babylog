// Journal tab: every journal entry (the app's comments), newest first, grouped
// by day, with a writing box on top. Infinite scroll to the oldest entry.
// Drawing, writing, editing and deleting are the <junior-journal> component's
// (../journal.js); this tab pages through babylog/journal (pages of 30, `next`
// cursor) and reloads after a change.

import { BASE_STYLE, JuniorTab, esc } from "../common.js";
import "../journal.js";

const PAGE = 30;

class JournalTab extends JuniorTab {
  constructor() {
    super();
    this.shadowRoot.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-act=retry]")) this._entries ? this._fetchMore() : this.load();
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

  async _fetchFirst(limit = PAGE) {
    const gen = this._gen;
    try {
      const res = await this.ctx.ws("babylog/journal", { limit });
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
      const res = await this.ctx.ws("babylog/journal", { before: this._next, limit: PAGE });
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
        <div class="head"><h2>Journal</h2></div>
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
      compose: "top",
      groups: true,
      link: true,
      empty: this._entries ? "No journal entries yet. Write the first one above, or add notes in the Junior app." : "",
    };
    list.entries = this._entries ?? [];
    if (this._error) foot.innerHTML = `<span class="err">Couldn't load the journal: ${esc(this._error)}</span> <button class="link" data-act="retry">Retry</button>`;
    else if (!this._entries) foot.innerHTML = `<span class="spinner"></span>`;
    else if (this._moreError) foot.innerHTML = `<span class="err">Couldn't load more: ${esc(this._moreError)}</span> <button class="link" data-act="retry">Retry</button>`;
    else if (this._next) foot.innerHTML = `<span class="spinner sentinel"></span>`;
    else foot.innerHTML = this._entries.length ? `<span class="end">The first entry</span>` : "";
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
  .foot { text-align:center; padding:8px 0 12px; font-size:13px; color:var(--secondary-text-color); min-height:20px; }
  .end::before, .end::after { content:"—"; margin:0 8px; opacity:.5; }
  .err { color:var(--error-color, #db4437); }
  @media (max-width: 480px) { .journal { padding:12px 12px 6px; } }
`;

if (!customElements.get("junior-journal-tab")) customElements.define("junior-journal-tab", JournalTab);
