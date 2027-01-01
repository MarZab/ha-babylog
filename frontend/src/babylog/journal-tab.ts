// Journal tab: entries newest first, grouped by day, with an Add button and filter chips on top:
// notes and photos by default, or all entries, or one kind. Infinite scroll to the oldest entry.
// <junior-journal> draws them, <junior-entry-sheet> adds, edits and deletes; this tab pages
// through babylog/entries (pages of 50, `next` cursor) and reloads after a change.

import { mdiFormatListBulleted, mdiPlus } from "@mdi/js";
import { css, html, nothing, type TemplateResult } from "lit";

import "../kit/ha/button.js";
import { baseStyles, errMsg, ICON, icon, JuniorTab, largeText, spinner } from "./common.js";
import { openAdd, type AddRequest, type EntryRequest } from "./entry-open.js";
import "./entry-sheet.js";
import type { JuniorEntrySheet } from "./entry-sheet.js";
import "./journal.js";
import type { EntriesPage, Entry, EntryKind } from "./types.js";

const PAGE = 50;
export const FILTERS: { id: string; label: string; kinds: EntryKind[] | null; icon: string }[] = [
  { id: "journal", label: "Notes, photos", kinds: ["comment", "photo"], icon: ICON.comment },
  { id: "all", label: "All", kinds: null, icon: mdiFormatListBulleted },
  { id: "sleep", label: "Sleep", kinds: ["sleep"], icon: ICON.sleep },
  { id: "feeds", label: "Feeds", kinds: ["feeding", "bottle"], icon: ICON.bottle },
  { id: "diapers", label: "Diapers", kinds: ["diaper"], icon: ICON.diaper },
  { id: "notes", label: "Notes", kinds: ["comment"], icon: ICON.comment },
  { id: "photos", label: "Photos", kinds: ["photo"], icon: ICON.photo },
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
      this._sheetEl.open((ev as CustomEvent<EntryRequest | AddRequest>).detail);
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
    const large = largeText(this.ctx);
    for (const el of [this, this._sheetEl]) el.toggleAttribute("large-text", large);
    const empty = this._entries
      ? FILTER === "all"
        ? "Nothing logged yet. Add the first entry here, or log in the Junior app."
        : FILTER === "journal"
          ? "No notes or photos yet. Add the first one, or drop photos here."
          : "Nothing of this kind logged yet."
      : "";
    return html`<div class="journal">
      <div class="chips" role="group" aria-label="Show">${FILTERS.map(
        (f) => html`<button class="chip${f.id === FILTER ? " on" : ""}" data-filter=${f.id} aria-pressed=${String(f.id === FILTER)}
          @click=${() => this._filter(f.id)}>${icon(f.icon)}${f.label}</button>`,
      )}</div>
      <junior-journal ?large-text=${large} .ctx=${this.ctx} .options=${{ add: true, groups: true, link: true, empty }} .entries=${this._entries ?? []}></junior-journal>
      <div class="foot">${this._foot()}</div>
    </div>
    <button class="fab" @click=${() => openAdd(this)}>${icon(mdiPlus)}Add</button>${this._sheetEl}`;
  }

  static styles = [
    baseStyles,
    css`
      .journal {
        max-width: 640px;
        margin: 0 auto;
        padding-bottom: 80px; /* the Add button floats over the end */
      }
      .chips {
        margin-bottom: 14px;
      }
      .empty {
        text-align: center;
      }
      .foot {
        text-align: center;
        padding: 0 0 12px;
        font-size: var(--f2);
        color: var(--secondary-text-color);
        min-height: 20px;
      }
      .err {
        color: var(--error-color, #db4437);
      }
      /* As Home Assistant's own add buttons (Settings > Automations). */
      .fab {
        position: fixed;
        right: calc(16px + var(--safe-area-inset-right, env(safe-area-inset-right, 0px)));
        bottom: calc(16px + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)));
        z-index: 4;
        height: 56px;
        padding: 0 22px 0 16px;
        display: flex;
        align-items: center;
        gap: 8px;
        border: 0;
        border-radius: 16px;
        background: var(--primary-color);
        color: var(--text-primary-color, white);
        font: inherit;
        font-size: var(--f2);
        font-weight: 500;
        box-shadow: 0 3px 8px rgba(0, 0, 0, 0.35);
        cursor: pointer;
      }
    `,
  ];
}

if (!customElements.get("junior-journal-tab")) customElements.define("junior-journal-tab", JournalTab);
