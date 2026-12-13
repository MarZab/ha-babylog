// Journal tab: entries newest first, grouped by day, with an add box on top and filter chips:
// notes and photos by default, or all entries, or one kind. Infinite scroll to the oldest entry.
// Drawing, adding, editing and deleting are <junior-journal>'s (journal.ts); this tab pages
// through babylog/entries (pages of 50, `next` cursor) and reloads after a change.

import { css, html, nothing, type TemplateResult } from "lit";

import "../kit/ha/button.js";
import { baseStyles, C, errMsg, JuniorTab, spinner } from "./common.js";
import type { EntryRequest } from "./entry-open.js";
import "./entry-sheet.js";
import type { JuniorEntrySheet } from "./entry-sheet.js";
import "./journal.js";
import type { EntriesPage, Entry, EntryKind } from "./types.js";

const PAGE = 50;
export const FILTERS: { id: string; label: string; kinds: EntryKind[] | null; color?: string }[] = [
  { id: "journal", label: "Notes & photos", kinds: ["comment", "photo"], color: C.note },
  { id: "all", label: "All", kinds: null },
  { id: "notes", label: "Notes", kinds: ["comment"], color: C.note },
  { id: "sleep", label: "Sleep", kinds: ["sleep"], color: C.sleep },
  { id: "feeds", label: "Feeds", kinds: ["feeding", "bottle"], color: C.bottle },
  { id: "diapers", label: "Diapers", kinds: ["diaper"], color: C.wet },
  { id: "photos", label: "Photos", kinds: ["photo"], color: C.photo },
];
let FILTER = "journal"; // notes and photos first; kept while the panel is open

export class JournalTab extends JuniorTab {
  _gen = 0;
  _entries: Entry[] | null = null;
  _next: string | null = null;
  _error: string | null = null;
  _moreError: string | null = null;
  _loading = false;
  _observer?: IntersectionObserver;
  _sheetEl: JuniorEntrySheet = document.createElement("junior-entry-sheet");

  constructor() {
    super();
    this.addEventListener("journal-changed", () => this.refresh());
    this.addEventListener("entry-edit", (ev) => {
      this._sheetEl.ctx = this.ctx;
      this._sheetEl.open((ev as CustomEvent<EntryRequest>).detail);
    });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this._observer?.disconnect();
  }

  // MARK: data

  load(): void {
    this._gen += 1;
    this._entries = null;
    this._next = null;
    this._error = null;
    this._moreError = null;
    this._loading = false;
    this.requestUpdate();
    void this._fetchFirst();
  }

  /** The app synced or an entry changed: reload as many entries as are shown (up to 100). */
  refresh(): void {
    if (!this._entries) return this.load();
    void this._fetchFirst(Math.min(100, Math.max(PAGE, this._entries.length)));
  }

  get _kinds(): { kinds?: EntryKind[] } {
    const kinds = FILTERS.find((f) => f.id === FILTER)?.kinds;
    return kinds ? { kinds } : {};
  }

  async _fetchFirst(limit = PAGE): Promise<void> {
    const gen = this._gen;
    try {
      const res = await this.ctx!.ws<EntriesPage>("babylog/entries", { limit, ...this._kinds });
      if (gen !== this._gen) return;
      this._entries = res.entries;
      this._next = res.next;
      this._error = null;
    } catch (err) {
      if (gen !== this._gen) return;
      if (!this._entries) this._error = errMsg(err);
    }
    this.requestUpdate();
  }

  async _fetchMore(): Promise<void> {
    if (this._loading || !this._next || !this._entries) return;
    const gen = this._gen;
    this._loading = true;
    this._moreError = null;
    try {
      const res = await this.ctx!.ws<EntriesPage>("babylog/entries", { before: this._next, limit: PAGE, ...this._kinds });
      if (gen !== this._gen) return;
      const seen = new Set(this._entries.map((e) => e.id));
      this._entries = this._entries.concat(res.entries.filter((e) => !seen.has(e.id)));
      this._next = res.next;
    } catch (err) {
      if (gen !== this._gen) return;
      this._moreError = errMsg(err);
    } finally {
      if (gen === this._gen) this._loading = false;
    }
    if (gen === this._gen) this.requestUpdate();
  }

  _filter(id: string): void {
    if (id === FILTER) return;
    FILTER = id;
    this.load();
  }

  _retry(): void {
    if (this._entries) void this._fetchMore();
    else this.load();
  }

  // MARK: render

  protected updated(): void {
    this._observe();
  }

  _observe(): void {
    const sentinel = this.shadowRoot?.querySelector(".sentinel");
    if (!sentinel || !this.isConnected) return;
    this._observer ??= new IntersectionObserver(
      (items) => {
        if (items.some((i) => i.isIntersecting)) void this._fetchMore();
      },
      { rootMargin: "600px 0px" },
    );
    // Re-observing reports the current state again, so a sentinel that stays in view loads the next page.
    this._observer.disconnect();
    this._observer.observe(sentinel);
  }

  _foot(): TemplateResult | typeof nothing {
    const retry = html`<ha-button class="link retry" appearance="plain" size="s" @click=${() => this._retry()}>Retry</ha-button>`;
    if (this._error) return html`<span class="err">Couldn't load the journal: ${this._error}</span> ${retry}`;
    if (!this._entries) return spinner();
    if (this._moreError) return html`<span class="err">Couldn't load more: ${this._moreError}</span> ${retry}`;
    if (this._next) return spinner("sentinel");
    return this._entries.length ? html`<span class="end">The start of the log</span>` : nothing;
  }

  render() {
    if (!this.ctx) return nothing;
    this._sheetEl.ctx = this.ctx;
    const empty = this._entries
      ? FILTER === "all"
        ? "Nothing logged yet. Add the first entry above, or log in the Junior app."
        : FILTER === "journal"
          ? "No notes or photos yet. Write one above, or drop photos here."
          : "Nothing of this kind logged yet."
      : "";
    return html`<div class="card journal">
      <div class="head"><h2>Journal</h2>
        <div class="filters">${FILTERS.map(
          (f) => html`<button class="filter${f.id === FILTER ? " on" : ""}" data-filter=${f.id} style="--c:${f.color ?? "var(--primary-color)"}"
            @click=${() => this._filter(f.id)}>${f.color ? html`<i></i>` : nothing}${f.label}</button>`,
        )}</div>
      </div>
      <junior-journal .ctx=${this.ctx} .options=${{ add: true, groups: true, link: true, empty }} .entries=${this._entries ?? []}></junior-journal>
      <div class="foot">${this._foot()}</div>
    </div>${this._sheetEl}`;
  }

  static styles = [
    baseStyles,
    css`
      .journal {
        max-width: 760px;
        margin: 0 auto;
        padding: 16px 20px 8px;
      }
      .filters {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .filter {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 1px solid var(--divider-color);
        background: none;
        color: var(--primary-text-color);
        font: inherit;
        font-size: 13px;
        border-radius: 16px;
        padding: 3px 11px;
        cursor: pointer;
      }
      .filter i {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--c);
      }
      .filter.on {
        border-color: var(--c);
        background: color-mix(in srgb, var(--c) 16%, transparent);
        font-weight: 500;
      }
      .foot {
        text-align: center;
        padding: 8px 0 12px;
        font-size: 13px;
        color: var(--secondary-text-color);
        min-height: 20px;
      }
      .end::before,
      .end::after {
        content: "—";
        margin: 0 8px;
        opacity: 0.5;
      }
      .err {
        color: var(--error-color, #db4437);
      }
      @media (max-width: 480px) {
        .journal {
          padding: 12px 12px 6px;
        }
      }
    `,
  ];
}

if (!customElements.get("junior-journal-tab")) customElements.define("junior-journal-tab", JournalTab);
