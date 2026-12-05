// Home Assistant's <ha-icon-button> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/components/ha-icon-button.ts (Apache-2.0, https://github.com/home-assistant/frontend): its
// own code, with decorators applied as calls, the kit's import paths and the integration's element
// names.

import type { CSSResultGroup, TemplateResult } from "lit";
import { css, html, LitElement } from "lit";
import { property } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import "./button.js";
import "./svg-icon.js";
import { decorate } from "./internal/decorate.js";

declare const __KIT_WA_PREFIX__: string;

export class HaIconButton extends LitElement {
  disabled = false;

  // SVG icon path (if you need a non SVG icon instead, use the provided slot to pass an <ha-icon> in)
  path?: string;

  // Label that is used for ARIA support and as tooltip. Passed to ha-button as
  // properties, so only its inner button gets them: as attributes on the
  // ha-button host, screen readers also announce the host as a named group.
  label?: string;

  // These should always be set as properties, not attributes,
  // so that only the <button> element gets the attribute
  ariaHasPopup!: "false" | "true" | "menu" | "listbox" | "tree" | "grid";

  ariaPressed!: "false" | "true" | "mixed";

  hideTitle = false;

  selected = false;

  href?: string;

  target?: "_blank" | "_parent" | "_self" | "_top";

  rel?: string;

  download?: string;

  static shadowRootOptions: ShadowRootInit = {
    mode: "open",
    delegatesFocus: true,
  };

  protected render(): TemplateResult {
    return html`
      <ha-button
        appearance="plain"
        variant="neutral"
        .accessibleLabel=${this.label ?? ""}
        .title=${this.hideTitle ? "" : (this.label ?? "")}
        aria-haspopup=${ifDefined(this.ariaHasPopup)}
        .ariaPressed=${this.ariaPressed ?? null}
        .disabled=${this.disabled}
        .iconTag=${this.path ? `${__KIT_WA_PREFIX__}ha-svg-icon` : "span"}
        .href=${this.href}
        .target=${this.target}
        .rel=${this.rel}
        .download=${this.download}
      >
        ${
          this.path
            ? html`<ha-svg-icon
                aria-hidden="true"
                .path=${this.path}
              ></ha-svg-icon>`
            : html`<span><slot></slot></span>`
        }
      </ha-button>
    `;
  }

  static styles: CSSResultGroup = css`
    :host {
      display: inline-block;
      outline: none;
      --ha-button-height: var(--ha-icon-button-size, 48px);
      background: var(--ha-icon-button-background);
      border: var(--ha-icon-button-border);
      border-radius: var(--ha-icon-button-border-radius);
    }
    ha-button {
      position: relative;
      isolation: isolate;
      --wa-form-control-padding-inline: var(
        --ha-icon-button-padding-inline,
        --ha-space-2
      );
      --wa-color-on-normal: currentColor;
      --wa-color-fill-quiet: transparent;
      --ha-button-label-overflow: visible;
      --ha-button-border-radius: var(--ha-icon-button-border-radius, 50%);
    }
    ha-button::after {
      content: "";
      position: absolute;
      inset: 0;
      z-index: -1;
      border-radius: var(--ha-icon-button-border-radius, 50%);
      background-color: currentColor;
      opacity: 0;
      pointer-events: none;
    }
    ha-button::part(base) {
      width: var(--wa-form-control-height);
      aspect-ratio: 1;
      outline-offset: -4px;
    }
    ha-button::part(label) {
      display: flex;
    }
    :host([selected]) ha-button::after {
      opacity: 0.1;
    }

    @media (hover: hover) {
      :host(:hover:not([disabled])) ha-button::after {
        opacity: 0.1;
      }
    }
  `;
}
decorate([property({ type: Boolean, reflect: true })], HaIconButton.prototype, "disabled");
decorate([property({ type: String })], HaIconButton.prototype, "path");
decorate([property({ type: String })], HaIconButton.prototype, "label");
decorate([property({ type: String, attribute: "aria-haspopup" })], HaIconButton.prototype, "ariaHasPopup");
decorate([property({ attribute: false })], HaIconButton.prototype, "ariaPressed");
decorate([property({ attribute: "hide-title", type: Boolean })], HaIconButton.prototype, "hideTitle");
decorate([property({ type: Boolean, reflect: true })], HaIconButton.prototype, "selected");
decorate([property()], HaIconButton.prototype, "href");
decorate([property()], HaIconButton.prototype, "target");
decorate([property()], HaIconButton.prototype, "rel");
decorate([property()], HaIconButton.prototype, "download");
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-icon-button`)) customElements.define(`${__KIT_WA_PREFIX__}ha-icon-button`, HaIconButton);

declare global {
  interface HTMLElementTagNameMap {
    "ha-icon-button": HaIconButton;
  }
}
