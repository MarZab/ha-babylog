// Home Assistant's <ha-row-item> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/components/item/ha-row-item.ts (Apache-2.0, https://github.com/home-assistant/frontend): its
// own code, with decorators applied as calls, the kit's import paths and the integration's element
// names.

import { HasSlotController } from "@home-assistant/webawesome/dist/internal/slot.js";
import type { CSSResultGroup, TemplateResult } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import type { HASSDomTargetEvent } from "./internal/fire_event.js";
import { decorate } from "./internal/decorate.js";

declare const __KIT_WA_PREFIX__: string;

/**
 * @element ha-row-item
 * @extends {LitElement}
 *
 * @summary
 * Generic row layout primitive. Renders a horizontal row with optional
 * leading/trailing slots and a stacked middle column (headline +
 * supporting text). Role-agnostic; use `ha-list-item-base` and its
 * subclasses for list semantics.
 *
 * @slot start - Leading container (usually icon/avatar).
 * @slot end - Trailing container (usually meta/chevron).
 * @slot headline - Primary text (overrides the `headline` attribute).
 * @slot supporting-text - Secondary text (overrides the `supporting-text` attribute).
 * @slot content - Escape hatch: replaces the entire middle column (headline + supporting-text).
 *
 * @csspart base - The outer container.
 * @csspart start - The leading slot wrapper.
 * @csspart content - The middle column wrapper.
 * @csspart headline - The headline wrapper.
 * @csspart supporting-text - The supporting-text wrapper.
 * @csspart end - The trailing slot wrapper.
 *
 * @cssprop --ha-row-item-padding-block - Vertical padding inside the row.
 * @cssprop --ha-row-item-padding-inline - Horizontal padding inside the row.
 * @cssprop --ha-row-item-gap - Gap between start, content, and end.
 * @cssprop --ha-row-item-min-height - Minimum row height.
 *
 * @attr {string} headline - Primary text. Overridden by the `headline` slot.
 * @attr {string} supporting-text - Secondary text. Overridden by the `supporting-text` slot.
 * @attr {boolean} wrap-headline - Wraps the headline onto multiple lines instead of truncating it.
 * @attr {boolean} wrap-supporting-text - Wraps the supporting text onto multiple lines instead of truncating it.
 * @attr {boolean} disabled - Dims the row and blocks pointer events.
 */
export class HaRowItem extends LitElement {
  public headline?: string;

  public supportingText?: string;

  public wrapHeadline = false;

  public wrapSupportingText = false;

  public disabled = false;

  protected readonly _slotController = new HasSlotController(
    this,
    "headline",
    "supporting-text",
    "content"
  );

  private _hasStart = false;

  private _hasEnd = false;

  private _onSlotChange(name: "start" | "end") {
    return (ev: HASSDomTargetEvent<HTMLSlotElement>) => {
      const slot = ev.target as HTMLSlotElement;
      const hasContent = slot
        .assignedNodes({ flatten: true })
        .some(
          (node) =>
            node.nodeType === Node.ELEMENT_NODE ||
            (node.nodeType === Node.TEXT_NODE &&
              (node as Text).textContent?.trim() !== "")
        );
      if (name === "start") {
        this._hasStart = hasContent;
      } else {
        this._hasEnd = hasContent;
      }
    };
  }

  protected render(): TemplateResult {
    return this._renderBase(this._renderInner());
  }

  protected _renderBase(inner: TemplateResult): TemplateResult {
    return html`<div part="base" class="base" id="item">${inner}</div>`;
  }

  protected _renderInner(): TemplateResult {
    return html`
      ${this._renderStart()}${this._renderContent()}${this._renderEnd()}
    `;
  }

  protected _renderContent(): TemplateResult {
    const hasContent = this._slotController.test("content");

    return html`<div part="content" class="content">
      ${
        hasContent
          ? html`<slot name="content"></slot>`
          : this._renderDefaultContent()
      }
    </div>`;
  }

  protected _renderStart(): TemplateResult {
    return html`<div part="start" class="start" ?hidden=${!this._hasStart}>
      <slot name="start" @slotchange=${this._onSlotChange("start")}></slot>
    </div>`;
  }

  protected _renderEnd(): TemplateResult {
    return html`<div part="end" class="end" ?hidden=${!this._hasEnd}>
      <slot name="end" @slotchange=${this._onSlotChange("end")}></slot>
    </div>`;
  }

  protected _renderDefaultContent(): TemplateResult {
    const hasHeadlineSlot = this._slotController.test("headline");
    const hasSupportingSlot = this._slotController.test("supporting-text");

    const showHeadline = hasHeadlineSlot || this.headline !== undefined;
    const showSupporting =
      hasSupportingSlot || this.supportingText !== undefined;

    return html`
      ${
        showHeadline
          ? html`<div part="headline" class="headline" id="headline">
              <slot name="headline">${this.headline ?? nothing}</slot>
            </div>`
          : nothing
      }
      ${
        showSupporting
          ? html`<div
              part="supporting-text"
              class="supporting"
              id="supporting-text"
            >
              <slot name="supporting-text"
                >${this.supportingText ?? nothing}</slot
              >
            </div>`
          : nothing
      }
    `;
  }

  static styles: CSSResultGroup = css`
    :host {
      display: block;
      color: var(--primary-text-color);
      font-size: var(--ha-font-size-m);
      line-height: var(--ha-line-height-normal);
    }
    :host([disabled]) {
      color: var(--disabled-text-color);
      pointer-events: none;
    }
    .base {
      position: relative;
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: var(--ha-row-item-gap, var(--ha-space-4));
      padding-block: var(--ha-row-item-padding-block, var(--ha-space-3));
      padding-inline: var(--ha-row-item-padding-inline, var(--ha-space-4));
      min-height: var(--ha-row-item-min-height, 48px);
      box-sizing: border-box;
    }
    .content {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      justify-content: center;
    }
    .start,
    .end {
      display: flex;
      align-items: center;
      flex: 0 0 auto;
    }
    .start[hidden],
    .end[hidden] {
      display: none;
    }
    .headline {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .supporting {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    :host([wrap-headline]) .headline,
    :host([wrap-supporting-text]) .supporting {
      white-space: normal;
    }
  `;
}
decorate([property({ type: String })], HaRowItem.prototype, "headline");
decorate([property({ type: String, attribute: "supporting-text" })], HaRowItem.prototype, "supportingText");
decorate([property({ type: Boolean, reflect: true, attribute: "wrap-headline" })], HaRowItem.prototype, "wrapHeadline");
decorate([property({ type: Boolean, reflect: true, attribute: "wrap-supporting-text" })], HaRowItem.prototype, "wrapSupportingText");
decorate([property({ type: Boolean, reflect: true })], HaRowItem.prototype, "disabled");
decorate([state()], HaRowItem.prototype, "_hasStart");
decorate([state()], HaRowItem.prototype, "_hasEnd");
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-row-item`)) customElements.define(`${__KIT_WA_PREFIX__}ha-row-item`, HaRowItem);

declare global {
  interface HTMLElementTagNameMap {
    "ha-row-item": HaRowItem;
  }
}
