// Home Assistant's <ha-bottom-sheet> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.7,
// src/components/ha-bottom-sheet.ts (Apache-2.0, https://github.com/home-assistant/frontend): its
// own code, with decorators applied as calls, the kit's import paths and the integration's element
// names.
// Corrected: a sheet closed by a swipe opens in its place the next time; prevent-scrim-close also
// stops an Escape while the focus is outside the sheet.

import "@home-assistant/webawesome/dist/components/drawer/drawer.js";
import type WaDrawer from "@home-assistant/webawesome/dist/components/drawer/drawer.js";
import type { ContextType } from "@lit/context";
import { css, html, LitElement, type PropertyValues } from "lit";
import { property, query, state } from "lit/decorators.js";
import { consume } from "./internal/consume.js";
import type { HASSDomEvent } from "./internal/fire_event.js";
import { fireEvent } from "./internal/fire_event.js";
import { isSwipeLocked } from "./internal/is-swipe-locked.js";
import { setModalOpen } from "./internal/open-modals.js";
import { SwipeGestureRecognizer } from "./internal/swipe-gesture-recognizer.js";
import { configContext } from "./internal/context.js";
import { ScrollableFadeMixin } from "./internal/scrollable-fade-mixin.js";
import { haStyleScrollbar } from "./internal/styles.js";
import { isIosApp } from "./internal/is_ios.js";
import { decorate } from "./internal/decorate.js";

declare const __KIT_WA_PREFIX__: string;

export const BOTTOM_SHEET_ANIMATION_DURATION_MS = 300;

/**
 * Home Assistant bottom sheet component.
 *
 * @element ha-bottom-sheet
 * @extends {LitElement}
 *
 * @cssprop --ha-bottom-sheet-height - Preferred height of the bottom sheet.
 * @cssprop --ha-bottom-sheet-max-height - Maximum height of the bottom sheet.
 * @cssprop --ha-bottom-sheet-max-width - Maximum width of the bottom sheet.
 * @cssprop --ha-bottom-sheet-border-radius - Top border radius of the bottom sheet.
 * @cssprop --ha-bottom-sheet-surface-background - Bottom sheet background color.
 * @cssprop --ha-bottom-sheet-surface-backdrop-filter - Bottom sheet surface backdrop filter.
 * @cssprop --ha-bottom-sheet-scrim-backdrop-filter - Bottom sheet scrim backdrop filter.
 * @cssprop --ha-bottom-sheet-scrim-color - Bottom sheet scrim color.
 *
 * @cssprop --ha-dialog-surface-background - Bottom sheet background color fallback.
 * @cssprop --ha-dialog-surface-backdrop-filter - Bottom sheet surface backdrop filter fallback.
 * @cssprop --ha-dialog-scrim-backdrop-filter - Bottom sheet scrim backdrop filter fallback.
 * @cssprop --dialog-backdrop-filter - Bottom sheet scrim backdrop filter legacy fallback.
 * @cssprop --mdc-dialog-scrim-color - Bottom sheet scrim color legacy fallback.
 */
export class HaBottomSheet extends ScrollableFadeMixin(LitElement) {
  public ariaLabelledBy?: string;

  public ariaDescribedBy?: string;

  public accessibleLabel?: string;

  public open = false;

  public flexContent = false;

  public preventScrimClose = false;

  private _drawerOpen = false;

  private _sliderInteractionActive = false;

  private _hassConfig?: ContextType<typeof configContext>;

  private _drawer!: HTMLElement;

  private _bodyElement!: HTMLDivElement;

  private _autofocusElement?: HTMLElement;

  protected get scrollableElement(): HTMLElement | null {
    return this._bodyElement;
  }

  private _gestureRecognizer = new SwipeGestureRecognizer();

  private _isDragging = false;

  private _escapePressed = false;

  private _handleShow = async (ev: Event) => {
    this._drawerOpen = true;
    this.open = true;
    if (ev.eventPhase === Event.AT_TARGET) {
      setModalOpen(this._drawer, true);
    }
    fireEvent(this, "opened");

    await this.updateComplete;

    requestAnimationFrame(() => {
      const element = this._autofocusElement;
      if (
        this._hassConfig?.auth.external &&
        isIosApp(this._hassConfig.auth.external)
      ) {
        if (element) {
          if (!element.id) {
            element.id = "ha-bottom-sheet-autofocus";
          }
          this._hassConfig.auth.external.fireMessage({
            type: "focus_element",
            payload: {
              element_id: element.id,
            },
          });
        }
        return;
      }
      element?.focus();
    });
  };

  private _handleAfterShow = () => {
    fireEvent(this, "after-show");
  };

  private _handleSliderInteractionStart = () => {
    this._sliderInteractionActive = true;
  };

  private _handleSliderInteractionStop = () => {
    this._sliderInteractionActive = false;
  };

  private _handleAfterHide = (ev: CustomEvent<{ source: Element }>) => {
    if (this._sliderInteractionActive) {
      this._drawerOpen = true;
      this.open = true;
      return;
    }

    if (ev.eventPhase === Event.AT_TARGET) {
      this.open = false;
      this._drawerOpen = false;
      setModalOpen(this._drawer, false);
      // the kit's: the swipe that closed it
      this.style.removeProperty("--dialog-transform");
      fireEvent(this, "closed");
    }
  };

  private _handleHide = (ev: CustomEvent<{ source: Element }>) => {
    // Ignore bubbled wa-hide events from nested drawers (e.g., picker bottom sheet)
    if (ev.eventPhase !== Event.AT_TARGET) {
      return;
    }

    const sourceIsDrawer = ev.detail.source === (ev.target as WaDrawer).drawer;

    if (this._sliderInteractionActive) {
      ev.preventDefault();
      this._drawerOpen = true;
      this.open = true;
      this._escapePressed = false;
      return;
    }
    // the kit's: _drawerOpen, still true unless the sheet itself closes
    const asked = this._escapePressed || this._drawerOpen;
    if (this.preventScrimClose && asked && sourceIsDrawer) {
      ev.preventDefault();
    }

    this._escapePressed = false;
  };

  private _handleKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") {
      this._escapePressed = true;
      if (this.preventScrimClose) {
        ev.preventDefault();
      }
      ev.stopPropagation();
      (ev.currentTarget as WaDrawer).open = false;
    }
  };

  private _handleCloseAction = (ev: Event) => {
    const shouldClose = ev
      .composedPath()
      .some(
        (node) =>
          node instanceof HTMLElement &&
          (node.getAttribute("data-dialog") === "close" ||
            node.getAttribute("data-drawer") === "close")
      );

    if (shouldClose) {
      this._drawerOpen = false;
    }
  };

  connectedCallback() {
    super.connectedCallback();
    this.addEventListener(
      "slider-interaction-start",
      this._handleSliderInteractionStart,
      {
        capture: true,
      }
    );
    this.addEventListener(
      "slider-interaction-stop",
      this._handleSliderInteractionStop,
      {
        capture: true,
      }
    );
  }

  protected updated(changedProperties: PropertyValues<this>): void {
    super.updated(changedProperties);
    if (changedProperties.has("open")) {
      this._drawerOpen = this.open;
    }
  }

  render() {
    return html`
      <wa-drawer
        id="drawer"
        placement="bottom"
        .open=${this._drawerOpen}
        .lightDismiss=${!this.preventScrimClose}
        .label=${this.accessibleLabel ?? ""}
        .ariaLabelledby=${this.ariaLabelledBy}
        .ariaDescribedby=${this.ariaDescribedBy}
        @keydown=${this._handleKeyDown}
        @wa-show=${this._handleShow}
        @wa-after-show=${this._handleAfterShow}
        @wa-hide=${this._handleHide}
        @wa-after-hide=${this._handleAfterHide}
        @click=${this._handleCloseAction}
        without-header
        @touchstart=${this._handleTouchStart}
      >
        <div class="handle-wrapper" aria-hidden="true">
          <div class="handle"></div>
        </div>
        <slot name="header"></slot>
        <div class="content-wrapper">
          <div id="body" class="body ha-scrollbar">
            <slot></slot>
          </div>
          ${this.renderScrollableFades()}
        </div>
        <slot name="footer"></slot>
      </wa-drawer>
    `;
  }

  private _handleTouchStart = (ev: TouchEvent) => {
    if (ev.touches.length > 1) {
      this._cancelResizing();
      return;
    }
    if (this.preventScrimClose) {
      return;
    }

    if (isSwipeLocked(ev.composedPath(), this._drawer)) {
      return;
    }

    // Stop propagation so parent bottom sheets don't also start tracking
    // this gesture (same pattern as _handleKeyDown for Escape)
    ev.stopPropagation();
    this._startResizing(ev.touches[0].clientY);
  };

  private _startResizing(clientY: number) {
    // register event listeners for drag handling
    document.addEventListener("touchmove", this._handleTouchMove, {
      passive: false,
    });
    document.addEventListener("touchend", this._handleTouchEnd);
    document.addEventListener("touchcancel", this._handleTouchEnd);

    this._gestureRecognizer.start(clientY);
  }

  private _handleTouchMove = (ev: TouchEvent) => {
    if (ev.touches.length > 1) {
      this._cancelResizing();
      return;
    }
    const currentY = ev.touches[0].clientY;
    const delta = this._gestureRecognizer.move(currentY);

    if (delta < 0) {
      ev.preventDefault();
      this._isDragging = true;
      requestAnimationFrame(() => {
        if (this._isDragging) {
          this.style.setProperty(
            "--dialog-transform",
            `translateY(${delta * -1}px)`
          );
        }
      });
    }
  };

  private _animateSnapBack() {
    // Add transition for smooth animation
    this.style.setProperty(
      "--dialog-transition",
      `transform ${BOTTOM_SHEET_ANIMATION_DURATION_MS}ms ease-out`
    );

    // Reset transform to snap back
    this.style.removeProperty("--dialog-transform");

    // Remove transition after animation completes
    setTimeout(() => {
      this.style.removeProperty("--dialog-transition");
    }, BOTTOM_SHEET_ANIMATION_DURATION_MS);
  }

  private _handleTouchEnd = () => {
    this._unregisterResizeHandlers();

    this._isDragging = false;

    const result = this._gestureRecognizer.end();

    // If velocity exceeds threshold, use velocity direction to determine action
    if (result.isSwipe) {
      if (result.isDownwardSwipe) {
        // Downward swipe - close the bottom sheet
        this._drawerOpen = false;
      } else {
        // Upward swipe - keep open and animate back
        this._animateSnapBack();
      }
      return;
    }

    // If velocity is below threshold, use position-based logic
    // Get the drawer height to calculate 50% threshold
    const drawerBody = this._drawer.shadowRoot?.querySelector(
      '[part="body"]'
    ) as HTMLElement;
    const drawerHeight = drawerBody?.offsetHeight || 0;

    // delta is negative when dragging down
    // Close if dragged down past 50% of the drawer height
    if (
      drawerHeight > 0 &&
      result.delta < 0 &&
      Math.abs(result.delta) > drawerHeight * 0.5
    ) {
      this._drawerOpen = false;
    } else {
      this._animateSnapBack();
    }
  };

  /**
   * A second finger makes it a pinch, like zooming a camera picture, which
   * never moves the sheet. Puts the sheet back where it was.
   */
  private _cancelResizing() {
    this._unregisterResizeHandlers();
    if (this._isDragging) {
      this._isDragging = false;
      this._animateSnapBack();
    }
  }

  private _unregisterResizeHandlers = () => {
    document.removeEventListener("touchmove", this._handleTouchMove);
    document.removeEventListener("touchend", this._handleTouchEnd);
    document.removeEventListener("touchcancel", this._handleTouchEnd);
  };

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this._drawer) {
      setModalOpen(this._drawer, false);
    }
    this.removeEventListener(
      "slider-interaction-start",
      this._handleSliderInteractionStart,
      {
        capture: true,
      }
    );
    this.removeEventListener(
      "slider-interaction-stop",
      this._handleSliderInteractionStop,
      {
        capture: true,
      }
    );
    this._unregisterResizeHandlers();
    this._isDragging = false;
  }

  static get styles() {
    return [
      ...super.styles,
      haStyleScrollbar,
      css`
        wa-drawer {
          --wa-color-surface-raised: transparent;
          --spacing: 0;
          --size: var(--ha-bottom-sheet-height, auto);
          --show-duration: ${BOTTOM_SHEET_ANIMATION_DURATION_MS}ms;
          --hide-duration: ${BOTTOM_SHEET_ANIMATION_DURATION_MS}ms;
        }
        wa-drawer::part(dialog) {
          max-height: min(
            var(--ha-bottom-sheet-max-height, 90vh),
            calc(100vh - max(var(--safe-area-inset-top), 48px))
          );
          max-height: min(
            var(--ha-bottom-sheet-max-height, 90dvh),
            calc(100dvh - max(var(--safe-area-inset-top), 48px))
          );
          align-items: center;
          transform: var(--dialog-transform);
          transition: var(--dialog-transition);
        }
        @media (prefers-reduced-motion: reduce) {
          wa-drawer {
            --wa-color-surface-raised: transparent;
            --spacing: 0;
            --size: var(--ha-bottom-sheet-height, auto);
            --show-duration: 1ms;
            --hide-duration: 1ms;
          }
          wa-drawer::part(dialog) {
            transition: 1ms;
          }
        }
        wa-drawer::part(dialog)::backdrop {
          backdrop-filter: var(
            --ha-bottom-sheet-scrim-backdrop-filter,
            var(
              --ha-dialog-scrim-backdrop-filter,
              var(--dialog-backdrop-filter, none)
            )
          );
          background-color: var(
            --ha-bottom-sheet-scrim-color,
            var(--mdc-dialog-scrim-color, none)
          );
        }
        wa-drawer::part(body) {
          max-width: var(--ha-bottom-sheet-max-width);
          width: 100%;
          position: relative;
          display: flex;
          flex-direction: column;
          border-top-left-radius: var(
            --ha-bottom-sheet-border-radius,
            var(--ha-dialog-border-radius, var(--ha-border-radius-2xl))
          );
          border-top-right-radius: var(
            --ha-bottom-sheet-border-radius,
            var(--ha-dialog-border-radius, var(--ha-border-radius-2xl))
          );
          background-color: var(
            --ha-bottom-sheet-surface-background,
            var(
              --ha-dialog-surface-background,
              var(--card-background-color, var(--ha-color-surface-default))
            )
          );
          backdrop-filter: var(
            --ha-bottom-sheet-surface-backdrop-filter,
            var(--ha-dialog-surface-backdrop-filter, none)
          );
          padding: var(
            --ha-bottom-sheet-padding,
            0 var(--safe-area-inset-right) var(--safe-area-inset-bottom)
              var(--safe-area-inset-left)
          );
        }
        :host([prevent-scrim-close]) .handle-wrapper {
          display: none;
        }
        .handle-wrapper {
          position: absolute;
          top: 0;
          inset-inline-start: 0;
          width: 100%;
          padding-bottom: 2px;
          display: flex;
          justify-content: center;
          align-items: center;
          pointer-events: none;
          z-index: 1;
        }
        .handle-wrapper .handle {
          height: 16px;
          width: 200px;
          display: flex;
          justify-content: center;
          align-items: center;
        }
        .handle-wrapper .handle::after {
          content: "";
          border-radius: var(--ha-border-radius-md);
          height: 4px;
          background: var(--ha-bottom-sheet-handle-color, var(--divider-color));
          width: 40px;
        }
        .content-wrapper {
          position: relative;
          flex: 1;
          display: flex;
          flex-direction: column;
          min-height: 0;
        }
        .body {
          padding: var(--ha-bottom-sheet-content-padding, 0);
          box-sizing: border-box;
        }
        :host([flexcontent]) .body {
          flex: 1;
          max-width: 100%;
          display: flex;
          flex-direction: column;
          padding: var(
            --ha-bottom-sheet-content-padding,
            var(
              --ha-bottom-sheet-padding,
              0 var(--safe-area-inset-right) var(--safe-area-inset-bottom)
                var(--safe-area-inset-left)
            )
          );
          box-sizing: border-box;
        }
        slot[name="footer"] {
          display: block;
          padding: 0;
        }
        ::slotted([slot="footer"]) {
          display: flex;
          padding: var(--ha-space-3) var(--ha-space-4) var(--ha-space-4)
            var(--ha-space-4);
          gap: var(--ha-space-3);
          justify-content: flex-end;
          align-items: center;
          width: 100%;
          box-sizing: border-box;
        }
        :host([flexcontent]) slot[name="footer"] {
          flex-shrink: 0;
        }
      `,
    ];
  }
}
decorate([property({ attribute: "aria-labelledby" })], HaBottomSheet.prototype, "ariaLabelledBy");
decorate([property({ attribute: "aria-describedby" })], HaBottomSheet.prototype, "ariaDescribedBy");
decorate([property({ attribute: false })], HaBottomSheet.prototype, "accessibleLabel");
decorate([property({ type: Boolean })], HaBottomSheet.prototype, "open");
decorate([property({ type: Boolean, reflect: true, attribute: "flexcontent" })], HaBottomSheet.prototype, "flexContent");
decorate([property({ type: Boolean, reflect: true, attribute: "prevent-scrim-close" })], HaBottomSheet.prototype, "preventScrimClose");
decorate([state()], HaBottomSheet.prototype, "_drawerOpen");
decorate([state()], HaBottomSheet.prototype, "_sliderInteractionActive");
decorate([state(), consume({ context: configContext, subscribe: true })], HaBottomSheet.prototype, "_hassConfig");
decorate([query("#drawer")], HaBottomSheet.prototype, "_drawer");
decorate([query("#body")], HaBottomSheet.prototype, "_bodyElement");
decorate([query("[autofocus]")], HaBottomSheet.prototype, "_autofocusElement");
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-bottom-sheet`)) customElements.define(`${__KIT_WA_PREFIX__}ha-bottom-sheet`, HaBottomSheet);

declare global {
  interface HASSDomEvents {
    "slider-interaction-start": undefined;
    "slider-interaction-stop": undefined;
  }
  interface HTMLElementEventMap {
    "slider-interaction-start": HASSDomEvent<
      HASSDomEvents["slider-interaction-start"]
    >;
    "slider-interaction-stop": HASSDomEvent<
      HASSDomEvents["slider-interaction-stop"]
    >;
  }
  interface HTMLElementTagNameMap {
    "ha-bottom-sheet": HaBottomSheet;
  }
}
