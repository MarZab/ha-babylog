// Home Assistant's <ha-tab-group-tab> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/components/ha-tab-group-tab.ts (Apache-2.0, https://github.com/home-assistant/frontend): its
// own code, with decorators applied as calls, the kit's import paths and the integration's element
// names.
// It extends Web Awesome's <wa-tab>.

import Tab from "@home-assistant/webawesome/dist/components/tab/tab.js";
import { css, type CSSResultGroup } from "lit";
import { } from "lit/decorators.js";

declare const __KIT_WA_PREFIX__: string;

export class HaTabGroupTab extends Tab {
  static get styles(): CSSResultGroup {
    return [
      Tab.styles,
      css`
        :host {
          font-size: var(--ha-font-size-m);
          --wa-color-brand-on-quiet: var(
            --ha-tab-active-text-color,
            var(--primary-color)
          );
          --wa-color-neutral-on-quiet: var(--wa-color-brand-on-quiet);
          opacity: 0.8;

          color: inherit;

          --wa-space-l: 16px;
        }

        :host([active]:not([disabled])) {
          opacity: 1;
        }

        @media (hover: hover) {
          :host(:hover:not([disabled]):not([active])) .tab {
            color: var(--wa-color-brand-on-quiet);
          }
        }
      `,
    ];
  }
}
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-tab-group-tab`)) customElements.define(`${__KIT_WA_PREFIX__}ha-tab-group-tab`, HaTabGroupTab);

declare global {
  interface HTMLElementTagNameMap {
    "ha-tab-group-tab": HaTabGroupTab;
  }
}
