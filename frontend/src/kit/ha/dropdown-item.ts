// Home Assistant's <ha-dropdown-item> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/components/ha-dropdown-item.ts (Apache-2.0, https://github.com/home-assistant/frontend): its
// own code, with decorators applied as calls, the kit's import paths and the integration's element
// names.
// It extends Web Awesome's <wa-dropdown-item>.

import DropdownItem from "@home-assistant/webawesome/dist/components/dropdown-item/dropdown-item.js";
import "@home-assistant/webawesome/dist/components/icon/icon.js";
import {
  mdiCheckboxBlankOutline,
  mdiCheckboxMarked,
  mdiMinusBox,
} from "@mdi/js";
import { css, type CSSResultGroup, html, type PropertyValues } from "lit";
import { property } from "lit/decorators.js";
import "./svg-icon.js";
import { decorate } from "./internal/decorate.js";

declare const __KIT_WA_PREFIX__: string;

/**
 * Home Assistant dropdown item component
 *
 * @element ha-dropdown-item
 * @extends {DropdownItem}
 *
 * @summary
 * A stylable dropdown item component supporting Home Assistant theming, variants, and appearances based on webawesome dropdown item.
 *
 */
export class HaDropdownItem extends DropdownItem {
  selected = false;

  indeterminate = false;

  public updated(changedProperties: PropertyValues<this>) {
    super.updated(changedProperties);
    if (
      this.type === "checkbox" &&
      (changedProperties.has("checked") ||
        changedProperties.has("indeterminate") ||
        changedProperties.has("type"))
    ) {
      this.setAttribute(
        "aria-checked",
        this.indeterminate ? "mixed" : this.checked ? "true" : "false"
      );
    }
  }

  protected renderCheckboxIcon() {
    return html`
      <ha-svg-icon
        id="check"
        part="checkmark"
        class=${this.checked || this.indeterminate ? "checked" : ""}
        .path=${
          this.indeterminate
            ? mdiMinusBox
            : this.checked
              ? mdiCheckboxMarked
              : mdiCheckboxBlankOutline
        }
      ></ha-svg-icon>
    `;
  }

  static get styles(): CSSResultGroup {
    return [
      DropdownItem.styles,
      css`
        :host {
          min-height: var(--ha-space-10);
          overflow-wrap: break-word;
        }

        #check {
          visibility: visible;
          flex-shrink: 0;
          color: var(--ha-color-border-neutral-normal);
        }

        #check.checked {
          color: var(--ha-color-fill-primary-loud-resting);
        }

        #icon ::slotted(*) {
          color: var(--ha-color-on-neutral-normal);
        }

        :host([variant="danger"]) #icon ::slotted(*) {
          color: var(--ha-color-on-danger-quiet);
        }

        :host([selected]) {
          font-weight: var(--ha-font-weight-medium);
          color: var(--primary-color);
          background-color: var(--ha-color-fill-primary-quiet-resting);
          --icon-primary-color: var(--primary-color);
        }
        :host([selected]:hover) {
          background-color: var(--ha-color-fill-primary-quiet-hover);
        }

        /* Long submenus, like the label list on a phone, scroll instead of
           running off the screen. */
        #submenu[popover] {
          max-height: calc(100dvh - var(--ha-space-4));
          overflow-y: auto;
        }
      `,
    ];
  }
}
decorate([property({ type: Boolean, reflect: true })], HaDropdownItem.prototype, "selected");
decorate([property({ type: Boolean })], HaDropdownItem.prototype, "indeterminate");
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-dropdown-item`)) customElements.define(`${__KIT_WA_PREFIX__}ha-dropdown-item`, HaDropdownItem);

declare global {
  interface HTMLElementTagNameMap {
    "ha-dropdown-item": HaDropdownItem;
  }
}
