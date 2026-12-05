// Home Assistant's <ha-svg-icon> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/components/ha-svg-icon.ts (Apache-2.0, https://github.com/home-assistant/frontend): its own
// code, with decorators applied as calls, the kit's import paths and the integration's element
// names.

import type { SVGTemplateResult } from "lit";
import { css, LitElement, nothing, svg } from "lit";
import { property } from "lit/decorators.js";
import { decorate } from "./internal/decorate.js";

declare const __KIT_WA_PREFIX__: string;

export class HaSvgIcon extends LitElement {
  public path?: string;

  public secondaryPath?: string;

  public viewBox?: string;

  protected render(): SVGTemplateResult {
    return svg`
    <svg
      viewBox=${this.viewBox || "0 0 24 24"}
      preserveAspectRatio="xMidYMid meet"
      focusable="false"
      role="img"
      aria-hidden="true"
    >
      <g>
        ${
          this.path
            ? svg`<path class="primary-path" d=${this.path}></path>`
            : nothing
        }
        ${
          this.secondaryPath
            ? svg`<path class="secondary-path" d=${this.secondaryPath}></path>`
            : nothing
        }
      </g>
    </svg>`;
  }

  static styles = css`
    :host {
      display: var(--ha-icon-display, inline-flex);
      align-items: center;
      justify-content: center;
      position: relative;
      vertical-align: middle;
      fill: var(--icon-primary-color, currentcolor);
      width: var(--mdc-icon-size, 24px);
      height: var(--mdc-icon-size, 24px);
    }
    svg {
      width: 100%;
      height: 100%;
      pointer-events: none;
      display: block;
    }
    path.primary-path {
      opacity: var(--icon-primary-opactity, 1);
    }
    path.secondary-path {
      fill: var(--icon-secondary-color, currentcolor);
      opacity: var(--icon-secondary-opactity, 0.5);
    }
  `;
}
decorate([property()], HaSvgIcon.prototype, "path");
decorate([property({ attribute: false })], HaSvgIcon.prototype, "secondaryPath");
decorate([property({ attribute: false })], HaSvgIcon.prototype, "viewBox");
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-svg-icon`)) customElements.define(`${__KIT_WA_PREFIX__}ha-svg-icon`, HaSvgIcon);
declare global {
  interface HTMLElementTagNameMap {
    "ha-svg-icon": HaSvgIcon;
  }
}
