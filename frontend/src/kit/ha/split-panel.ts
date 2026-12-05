// Home Assistant's <ha-split-panel> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/components/ha-split-panel.ts (Apache-2.0, https://github.com/home-assistant/frontend): its
// own code, with decorators applied as calls, the kit's import paths and the integration's element
// names.
// It extends Web Awesome's <wa-split-panel>.

import SplitPanel from "@home-assistant/webawesome/dist/components/split-panel/split-panel.js";
import type { CSSResultGroup } from "lit";
import { css } from "lit";
import { } from "lit/decorators.js";

declare const __KIT_WA_PREFIX__: string;

export class HaSplitPanel extends SplitPanel {
  static get styles(): CSSResultGroup {
    return [
      SplitPanel.styles,
      css`
        :host {
          --divider-width: var(--ha-split-panel-divider-width, 2px);
          --divider-hit-area: var(--ha-split-panel-divider-hit-area, 12px);
          --min: var(--ha-split-panel-min, 0);
          --max: var(--ha-split-panel-max, 100%);
        }

        .divider {
          background-color: var(--divider-color);
          transition: background-color var(--ha-animation-duration-fast)
            ease-out;
        }

        /* Grip affordance so the divider reads as draggable. The divider
           already centers its children via flexbox, so keep this in flow.
           Consumers slotting their own divider handle can hide it with
           --ha-split-panel-grip-display: none. */
        .divider::before {
          content: "";
          width: 2px;
          height: var(--ha-space-8);
          display: var(--ha-split-panel-grip-display, block);
          border-radius: var(--ha-border-radius-pill, 9999px);
          background-color: var(--secondary-text-color);
          opacity: 0.5;
          transition: opacity var(--ha-animation-duration-fast) ease-out;
        }

        /* In vertical orientation the divider is horizontal, so the grip pill
           lies flat instead of standing upright. */
        :host([orientation="vertical"]) .divider::before {
          width: var(--ha-space-8);
          height: 2px;
        }

        @media (hover: hover) {
          :host(:not([disabled])) .divider:hover {
            background-color: var(--primary-color);
          }
          :host(:not([disabled])) .divider:hover::before {
            opacity: 1;
          }
        }

        :host(:not([disabled])) .divider:focus-visible {
          background-color: var(--primary-color);
        }
      `,
    ];
  }
}
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-split-panel`)) customElements.define(`${__KIT_WA_PREFIX__}ha-split-panel`, HaSplitPanel);

declare global {
  interface HTMLElementTagNameMap {
    "ha-split-panel": HaSplitPanel;
  }
}
