// A row of a list that is swiped aside for its actions (from ha-integration-kit; do not edit,
// `mise run kit:update` replaces frontend/src/kit/).
//
//   swipeRow(html`<div class="row">${item.name}</div>`, [
//     { label: "Used", path: mdiCheck, run: () => this.use(item) },
//     { label: "Delete", path: mdiDelete, danger: true, run: () => this.delete(item) },
//   ])
//
// Swiping shows the buttons, a tap on one runs it. Offer the same actions in a menu too: nothing shows
// that a row can be swiped, least of all to a keyboard or a screen reader. Draw the list with repeat()
// and a key, or an open row can stay open over another item. The browser does the scrolling, so the
// page still scrolls up and down from a row.

import { css, html, LitElement, nothing, type TemplateResult } from "lit";
import { html as staticHtml, unsafeStatic } from "lit/static-html.js";

import "./wa-icon.js";

declare const __KIT_WA_PREFIX__: string;

export interface SwipeAction {
  label: string;
  /** An icon above the label, from @mdi/js. */
  path?: string;
  /** In the error colour, for a destructive action. */
  danger?: boolean;
  run: () => unknown;
}

const DECIDED = 3; // px before a touch counts as sideways or vertical
const OPEN = 8; // px scrolled before a row counts as open

let open: KitSwipeRow | undefined; // one at a time

export class KitSwipeRow extends LitElement {
  static properties = { actions: { attribute: false } };
  declare actions: SwipeAction[];

  private _closing = false; // closing scrolls too
  private _touch?: { x: number; y: number; sideways?: boolean };

  constructor() {
    super();
    this.actions = [];
    this.addEventListener("click", this._tapped, true);
    this.addEventListener("pointerdown", this._pressed, true);
  }

  static styles = css`
    :host {
      display: block;
    }
    .scroller {
      display: flex;
      overflow: auto hidden;
      overscroll-behavior-x: contain;
      scroll-snap-type: x mandatory;
      scrollbar-width: none;
      outline: none;
    }
    .scroller::-webkit-scrollbar {
      display: none;
    }
    .row {
      flex: 0 0 100%;
      min-width: 0;
      scroll-snap-align: start;
    }
    .actions {
      flex: none;
      display: flex;
      scroll-snap-align: end;
    }
    button {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 4px;
      width: 88px;
      min-height: 44px;
      padding: 4px;
      border: 0;
      font: 500 13px/1.2 var(--ha-font-family-body, Roboto, sans-serif);
      color: var(--text-primary-color, #fff);
      background: var(--primary-color);
      cursor: pointer;
      overflow-wrap: anywhere;
      -webkit-tap-highlight-color: transparent;
    }
    button.danger {
      background: var(--error-color);
    }
    button:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: -4px;
    }
    wa-icon {
      font-size: 22px;
    }
  `;

  private get _scroller(): HTMLElement | null {
    return this.renderRoot?.querySelector<HTMLElement>(".scroller") ?? null;
  }

  /** Puts the row back. */
  close(): void {
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    this._closing = Boolean(this._scroller?.scrollLeft);
    this._scroller?.scrollTo({ left: 0, behavior: smooth ? "smooth" : "instant" });
    this._closed();
  }

  private _closed(): void {
    if (open !== this) return;
    open = undefined;
    document.removeEventListener("pointerdown", this._elsewhere, true);
    this.renderRoot.querySelector(".actions")?.setAttribute("inert", "");
  }

  private readonly _elsewhere = (ev: Event): void => {
    if (!ev.composedPath().includes(this)) this.close();
  };

  private _scrolled(ev: Event): void {
    const aside = Math.abs((ev.currentTarget as HTMLElement).scrollLeft) > OPEN; // negative in right-to-left
    if (!aside) {
      this._closing = false;
      return this._closed();
    }
    if (open === this || this._closing) return;
    open?.close();
    open = this;
    document.addEventListener("pointerdown", this._elsewhere, true);
    this.renderRoot.querySelector(".actions")?.removeAttribute("inert");
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this._closed();
    if (this._scroller) this._scroller.scrollLeft = 0;
  }

  private readonly _start = {
    handleEvent: (ev: TouchEvent): void => {
      this._closing = false;
      const { clientX: x, clientY: y } = ev.touches[0];
      this._touch = { x, y };
    },
    passive: true,
  };

  /** Keeps a sideways swipe from a bottom sheet around the row, which would follow the finger. */
  private readonly _move = {
    handleEvent: (ev: TouchEvent): void => {
      const from = this._touch;
      if (!from) return;
      const x = Math.abs(ev.touches[0].clientX - from.x);
      const y = Math.abs(ev.touches[0].clientY - from.y);
      if (Math.max(x, y) >= DECIDED) from.sideways ??= x > y;
      if (from.sideways !== false) ev.stopPropagation();
    },
    passive: true,
  };

  /** The event is on an open row, not on its actions. */
  private _onAside(ev: Event): boolean {
    return open === this && !ev.composedPath().includes(this.renderRoot.querySelector(".actions")!);
  }

  /** No long press on an open row. */
  private readonly _pressed = (ev: Event): void => {
    if (this._onAside(ev)) ev.stopPropagation();
  };

  /** A tap on an open row only closes it. */
  private readonly _tapped = (ev: Event): void => {
    if (!this._onAside(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    this.close();
  };

  render() {
    return html`<div
      class="scroller"
      tabindex="-1"
      @scroll=${this._scrolled}
      @touchstart=${this._start}
      @touchmove=${this._move}
      @wheel=${{ handleEvent: () => (this._closing = false), passive: true }}
    >
      <div class="row"><slot></slot></div>
      <div class="actions" inert>
        ${this.actions.map(
          ({ label, path, danger, run }) => html`<button
            type="button"
            class=${danger ? "danger" : ""}
            @click=${() => {
              this.close();
              run();
            }}
          >
            ${path ? html`<wa-icon .path=${path}></wa-icon>` : nothing}${label}
          </button>`,
        )}
      </div>
    </div>`;
  }
}

const tag = `${__KIT_WA_PREFIX__}kit-swipe-row`;
if (!customElements.get(tag)) customElements.define(tag, KitSwipeRow);
const name = unsafeStatic(tag);

/** `row` with `actions` beside it, for a list. */
export const swipeRow = (row: unknown, actions: SwipeAction[]): TemplateResult =>
  staticHtml`<${name} .actions=${actions}>${row}</${name}>`;
