// Home Assistant's <ha-tooltip> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/components/ha-tooltip.ts (Apache-2.0, https://github.com/home-assistant/frontend): its own
// code, with decorators applied as calls, the kit's import paths and the integration's element
// names.
// It extends Web Awesome's <wa-tooltip>.

import Tooltip from "@home-assistant/webawesome/dist/components/tooltip/tooltip.js";
import type { CSSResultGroup } from "lit";
import { css } from "lit";
import { property } from "lit/decorators.js";
import { decorate } from "./internal/decorate.js";

declare const __KIT_WA_PREFIX__: string;

export class HaTooltip extends Tooltip {
  /** The amount of time to wait before showing the tooltip when the user mouses in. */
  showDelay = 350;

  /** The amount of time to wait before hiding the tooltip when the user mouses out.. */
  hideDelay = 150;

  static get styles(): CSSResultGroup {
    return [
      Tooltip.styles,
      css`
        :host {
          --wa-tooltip-background-color: var(
            --ha-tooltip-background-color,
            var(--ha-color-surface-default)
          );
          --wa-tooltip-content-color: var(
            --ha-tooltip-text-color,
            var(--primary-text-color)
          );
          --wa-tooltip-font-family: var(
            --ha-tooltip-font-family,
            var(--ha-font-family-body)
          );
          --wa-tooltip-font-size: var(
            --ha-tooltip-font-size,
            var(--ha-font-size-m)
          );
          --wa-tooltip-font-weight: var(
            --ha-tooltip-font-weight,
            var(--ha-font-weight-medium)
          );
          --wa-tooltip-line-height: var(
            --ha-tooltip-line-height,
            var(--ha-line-height-condensed)
          );
          --wa-tooltip-padding: var(--ha-tooltip-padding, var(--ha-space-2));
          --wa-tooltip-border-radius: var(
            --ha-tooltip-border-radius,
            var(--ha-border-radius-md)
          );
          --wa-tooltip-arrow-size: var(--ha-tooltip-arrow-size, 0px);
          --wa-tooltip-border-width: 0px;
          --wa-z-index-tooltip: 1000;
        }

        .tooltip::part(popup) {
          animation-duration: var(--ha-tooltip-animation-duration, 0);
        }

        .body {
          box-shadow: var(--ha-tooltip-box-shadow, var(--ha-box-shadow-m));
        }
      `,
    ];
  }
}
decorate([property({ attribute: "show-delay", type: Number })], HaTooltip.prototype, "showDelay");
decorate([property({ attribute: "hide-delay", type: Number })], HaTooltip.prototype, "hideDelay");
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-tooltip`)) customElements.define(`${__KIT_WA_PREFIX__}ha-tooltip`, HaTooltip);

declare global {
  interface HTMLElementTagNameMap {
    "ha-tooltip": HaTooltip;
  }
}
