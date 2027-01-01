// Home Assistant's <ha-adaptive-dialog> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.7,
// src/components/ha-adaptive-dialog.ts (Apache-2.0, https://github.com/home-assistant/frontend):
// its own code, with decorators applied as calls, the kit's import paths and the integration's
// element names.

import { mdiClose } from "@mdi/js";
import type { ContextType } from "@lit/context";
import { createContext, provide } from "@lit/context";
import { css, html, LitElement, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { consume } from "./internal/consume.js";
import { listenMediaQuery } from "./internal/media_query.js";
import { internationalizationContext } from "./internal/context.js";
import "./bottom-sheet.js";
import "./dialog-header.js";
import "./icon-button.js";
import "./dialog.js";
import type { DialogWidth } from "./dialog.js";
import { decorate } from "./internal/decorate.js";

declare const __KIT_WA_PREFIX__: string;

export type DialogSheetMode = "dialog" | "bottom-sheet";

export const adaptiveDialogModeContext =
  createContext<DialogSheetMode>("adaptiveDialogMode");

export const ADAPTIVE_DIALOG_MEDIA_QUERY =
  "(max-width: 870px), (max-height: 500px)";

/**
 * Home Assistant adaptive dialog component
 *
 * @element ha-adaptive-dialog
 * @extends {LitElement}
 *
 * @summary
 * A responsive dialog component that automatically switches between a full dialog (ha-dialog)
 * and a bottom sheet (ha-bottom-sheet) based on screen size. Uses dialog mode on larger screens
 * (>870px width and >500px height) and bottom sheet mode on smaller screens or mobile devices.
 *
 * @slot header - Replace the entire header area.
 * @slot headerNavigationIcon - Leading header action (e.g. close/back button).
 * @slot headerTitle - Custom title content (used when header-title is not set).
 * @slot headerSubtitle - Custom subtitle content (used when header-subtitle is not set).
 * @slot headerActionItems - Trailing header actions (e.g. buttons, menus).
 * @slot - Dialog/sheet content body.
 * @slot footer - Dialog/sheet footer content.
 *
 * @cssprop --ha-dialog-surface-background - Dialog/sheet background color.
 * @cssprop --ha-dialog-surface-backdrop-filter - Dialog/sheet backdrop filter.
 * @cssprop --dialog-box-shadow - Dialog box shadow (dialog mode only).
 * @cssprop --ha-dialog-border-radius - Border radius of the dialog surface (dialog mode only).
 * @cssprop --ha-dialog-show-duration - Show animation duration (dialog mode only).
 * @cssprop --ha-dialog-hide-duration - Hide animation duration (dialog mode only).
 * @cssprop --ha-dialog-scrim-backdrop-filter - Dialog/sheet scrim backdrop filter.
 * @cssprop --dialog-backdrop-filter - Dialog/sheet scrim backdrop filter (legacy).
 * @cssprop --mdc-dialog-scrim-color - Dialog/sheet scrim color (legacy).
 * @cssprop --ha-bottom-sheet-surface-background - Bottom sheet background color (sheet mode only).
 * @cssprop --ha-bottom-sheet-surface-backdrop-filter - Bottom sheet backdrop filter (sheet mode only).
 * @cssprop --ha-bottom-sheet-scrim-backdrop-filter - Bottom sheet scrim backdrop filter (sheet mode only).
 * @cssprop --ha-bottom-sheet-scrim-color - Bottom sheet scrim color (sheet mode only).
 *
 * @attr {boolean} open - Controls the dialog/sheet open state.
 * @attr {("alert"|"standard")} type - Dialog type (dialog mode only). Defaults to "standard".
 * @attr {("small"|"medium"|"large"|"full")} width - Preferred dialog width preset (dialog mode only). Defaults to "medium".
 * @attr {boolean} prevent-scrim-close - Prevents closing by clicking the scrim/overlay.
 * @attr {string} header-title - Header title text. If not set, the headerTitle slot is used.
 * @attr {string} header-subtitle - Header subtitle text. If not set, the headerSubtitle slot is used.
 * @attr {("above"|"below")} header-subtitle-position - Position of the subtitle relative to the title. Defaults to "below".
 * @attr {boolean} flexcontent - Makes the content body a flex container.
 * @attr {boolean} without-header - Hides the default header.
 * @attr {boolean} hide-close-button - Hides the default close button.
 * @attr {boolean} allow-mode-change - When set, the component can switch between dialog and bottom-sheet modes as the viewport changes.
 * @prop {string} accessibleLabel - Accessible name for dialogs that put their title in a slot.
 *
 * @event opened - Fired when the dialog/sheet is shown.
 * @event closed - Fired after the dialog/sheet is hidden.
 * @event after-show - Fired after show animation completes.
 *
 * @remarks
 * **Responsive Behavior:**
 * The component automatically switches between dialog and bottom sheet modes based on viewport size.
 * Dialog mode is used for screens wider than 870px and taller than 500px.
 * Bottom sheet mode is used for mobile devices and smaller screens.
 *
 * By default, the mode is determined once at mount time and is then kept stable to avoid state
 * loss (like form resets) during viewport changes. Set `allow-mode-change` to opt into live
 * mode switching while the dialog is open.
 *
 * **Focus Management:**
 * To automatically focus an element when opened, add the `autofocus` attribute to it.
 * Components with `delegatesFocus: true` (like `ha-form`) will forward focus to their first focusable child.
 * Example: `<ha-form autofocus .schema=${schema}></ha-form>`
 */
export class HaAdaptiveDialog extends LitElement {
  public ariaLabelledBy?: string;

  public ariaDescribedBy?: string;

  public open = false;

  public type: "alert" | "standard" = "standard";

  public width: DialogWidth = "medium";

  public preventScrimClose = false;

  public headerTitle?: string;

  public accessibleLabel?: string;

  public headerSubtitle?: string;

  public headerSubtitlePosition: "above" | "below" = "below";

  public allowModeChange = false;

  public withoutHeader = false;

  public hideCloseButton = false;

  public flexContent = false;

  public mode: DialogSheetMode = "dialog";

  protected _i18n?: ContextType<typeof internationalizationContext>;

  private _unsubMediaQuery?: () => void;

  private _modeSet = false;

  connectedCallback() {
    super.connectedCallback();
    this._unsubMediaQuery = listenMediaQuery(
      ADAPTIVE_DIALOG_MEDIA_QUERY,
      (matches) => {
        if (!this._modeSet || this.allowModeChange) {
          this.mode = matches ? "bottom-sheet" : "dialog";
          this._modeSet = true;
        }
      }
    );
  }

  protected get _defaultAriaLabelledBy() {
    return (
      this.ariaLabelledBy ||
      (this.headerTitle !== undefined ? "ha-dialog-title" : undefined)
    );
  }

  protected _renderCloseButton(
    slotName: "navigationIcon" | "headerNavigationIcon"
  ) {
    if (this.hideCloseButton) {
      return html`<span slot=${slotName}></span>`;
    }

    return html`
      <slot name="headerNavigationIcon" slot=${slotName}>
        <ha-icon-button
          data-dialog="close"
          .label=${this._i18n?.localize?.("ui.common.close") ?? "Close"}
          .path=${mdiClose}
        ></ha-icon-button>
      </slot>
    `;
  }

  protected _renderHeaderContent() {
    return html`
      <ha-dialog-header .subtitlePosition=${this.headerSubtitlePosition}>
        ${this._renderCloseButton("navigationIcon")}
        ${
          this.headerTitle !== undefined
            ? html`<span slot="title" class="title" id="ha-dialog-title">
                ${this.headerTitle}
              </span>`
            : html`<slot name="headerTitle" slot="title"></slot>`
        }
        ${
          this.headerSubtitle !== undefined
            ? html`<span slot="subtitle">${this.headerSubtitle}</span>`
            : html`<slot name="headerSubtitle" slot="subtitle"></slot>`
        }
        <slot name="headerActionItems" slot="actionItems"></slot>
      </ha-dialog-header>
    `;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._unsubMediaQuery?.();
    this._unsubMediaQuery = undefined;
    this._modeSet = false;
  }

  render() {
    if (this.mode === "bottom-sheet") {
      return html`
        <ha-bottom-sheet
          .accessibleLabel=${this.accessibleLabel ?? this.headerTitle}
          .ariaLabelledBy=${this.ariaLabelledBy}
          .ariaDescribedBy=${this.ariaDescribedBy}
          .flexContent=${this.flexContent}
          .open=${this.open}
          .preventScrimClose=${this.preventScrimClose}
        >
          ${
            !this.withoutHeader
              ? html`
                  <slot name="header" slot="header"
                    >${this._renderHeaderContent()}</slot
                  >
                `
              : nothing
          }
          <slot></slot>
          <slot name="footer" slot="footer"></slot>
        </ha-bottom-sheet>
      `;
    }

    return html`
      <ha-dialog
        .open=${this.open}
        .type=${this.type}
        .width=${this.width}
        .preventScrimClose=${this.preventScrimClose}
        .ariaLabelledBy=${this.ariaLabelledBy}
        .ariaDescribedBy=${this.ariaDescribedBy}
        .headerTitle=${this.headerTitle}
        .accessibleLabel=${this.accessibleLabel}
        .headerSubtitle=${this.headerSubtitle}
        .headerSubtitlePosition=${this.headerSubtitlePosition}
        .flexContent=${this.flexContent}
        .withoutHeader=${this.withoutHeader}
      >
        ${this._renderCloseButton("headerNavigationIcon")}
        <slot name="headerTitle" slot="headerTitle"></slot>
        <slot name="headerSubtitle" slot="headerSubtitle"></slot>
        <slot name="headerActionItems" slot="headerActionItems"></slot>
        <slot></slot>
        <slot name="footer" slot="footer"></slot>
      </ha-dialog>
    `;
  }

  static get styles() {
    return [
      css`
        ha-bottom-sheet {
          --ha-bottom-sheet-border-radius: var(--ha-border-radius-2xl);
          --ha-bottom-sheet-surface-background: var(
            --ha-dialog-surface-background,
            var(--card-background-color, var(--ha-color-surface-default))
          );
          --ha-bottom-sheet-padding: 0 var(--safe-area-inset-right)
            var(--safe-area-inset-bottom) var(--safe-area-inset-left);
          --ha-bottom-sheet-content-padding: var(
            --dialog-content-padding,
            0 var(--ha-space-6) var(--ha-space-6) var(--ha-space-6)
          );
        }
      `,
    ];
  }
}
decorate([property({ attribute: "aria-labelledby" })], HaAdaptiveDialog.prototype, "ariaLabelledBy");
decorate([property({ attribute: "aria-describedby" })], HaAdaptiveDialog.prototype, "ariaDescribedBy");
decorate([property({ type: Boolean, reflect: true })], HaAdaptiveDialog.prototype, "open");
decorate([property({ reflect: true })], HaAdaptiveDialog.prototype, "type");
decorate([property({ type: String, reflect: true, attribute: "width" })], HaAdaptiveDialog.prototype, "width");
decorate([property({ type: Boolean, reflect: true, attribute: "prevent-scrim-close" })], HaAdaptiveDialog.prototype, "preventScrimClose");
decorate([property({ attribute: "header-title" })], HaAdaptiveDialog.prototype, "headerTitle");
decorate([property({ attribute: false })], HaAdaptiveDialog.prototype, "accessibleLabel");
decorate([property({ attribute: "header-subtitle" })], HaAdaptiveDialog.prototype, "headerSubtitle");
decorate([property({ type: String, attribute: "header-subtitle-position" })], HaAdaptiveDialog.prototype, "headerSubtitlePosition");
decorate([property({ type: Boolean, attribute: "allow-mode-change" })], HaAdaptiveDialog.prototype, "allowModeChange");
decorate([property({ type: Boolean, attribute: "without-header" })], HaAdaptiveDialog.prototype, "withoutHeader");
decorate([property({ type: Boolean, attribute: "hide-close-button" })], HaAdaptiveDialog.prototype, "hideCloseButton");
decorate([property({ type: Boolean, reflect: true, attribute: "flexcontent" })], HaAdaptiveDialog.prototype, "flexContent");
decorate([provide({ context: adaptiveDialogModeContext }), state()], HaAdaptiveDialog.prototype, "mode");
decorate([state(), consume({ context: internationalizationContext, subscribe: true })], HaAdaptiveDialog.prototype, "_i18n");
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-adaptive-dialog`)) customElements.define(`${__KIT_WA_PREFIX__}ha-adaptive-dialog`, HaAdaptiveDialog);

declare global {
  interface HTMLElementTagNameMap {
    "ha-adaptive-dialog": HaAdaptiveDialog;
  }
}
