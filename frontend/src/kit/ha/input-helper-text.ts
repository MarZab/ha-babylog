// Home Assistant's <ha-input-helper-text> for panels (from ha-integration-kit; do not edit, `mise
// run kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/components/ha-input-helper-text.ts (Apache-2.0, https://github.com/home-assistant/frontend):
// its own code, with decorators applied as calls, the kit's import paths and the integration's
// element names.

import type { TemplateResult } from "lit";
import { css, html, LitElement } from "lit";
import { } from "lit/decorators.js";

declare const __KIT_WA_PREFIX__: string;

class InputHelperText extends LitElement {
  protected render(): TemplateResult {
    return html`<slot></slot>`;
  }

  static styles = css`
    :host {
      display: block;
      color: var(--mdc-text-field-label-ink-color, rgba(0, 0, 0, 0.6));
      font-size: var(--ha-font-size-s);
      padding-left: 16px;
      padding-right: 16px;
      padding-inline-start: 16px;
      padding-inline-end: 16px;
      letter-spacing: 0.0333333333em;
      line-height: normal;
    }
  `;
}
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-input-helper-text`)) customElements.define(`${__KIT_WA_PREFIX__}ha-input-helper-text`, InputHelperText);

declare global {
  interface HTMLElementTagNameMap {
    "ha-input-helper-text": InputHelperText;
  }
}
