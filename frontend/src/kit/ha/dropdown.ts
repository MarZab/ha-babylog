// Home Assistant's <ha-dropdown> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/components/ha-dropdown.ts (Apache-2.0, https://github.com/home-assistant/frontend): its own
// code, with decorators applied as calls, the kit's import paths and the integration's element
// names.
// It extends Web Awesome's <wa-dropdown>.

import Dropdown from "@home-assistant/webawesome/dist/components/dropdown/dropdown.js";
import { css, type CSSResultGroup } from "lit";
import { property } from "lit/decorators.js";
import type { HaDropdownItem } from "./dropdown-item.js";
import type { HaIconButton } from "./icon-button.js";
import { decorate } from "./internal/decorate.js";

declare const __KIT_WA_PREFIX__: string;

/**
 * Event type for the ha-dropdown component when an item is selected.
 * @param TValue - The type of the selected item's `value`.
 * @param TData - The type of the selected item's `data` when set on `ha-dropdown-item`.
 */
export type HaDropdownSelectEvent<TValue = string, TData = undefined> = [
  TData,
] extends [undefined]
  ? CustomEvent<{
      item: Omit<HaDropdownItem, "value"> & { value: TValue };
    }>
  : CustomEvent<{
      item: Omit<HaDropdownItem, "value"> & { value: TValue; data: TData };
    }>;

/**
 * Home Assistant dropdown component
 *
 * @element ha-dropdown
 * @extends {Dropdown}
 *
 * @summary
 * A stylable dropdown component supporting Home Assistant theming, variants, and appearances based on webawesome dropdown.
 *
 */
// @ts-ignore Allow to set an alternative anchor element
export class HaDropdown extends Dropdown {
  dropdownTag = `${__KIT_WA_PREFIX__}ha-dropdown`;

  dropdownItemTag = `${__KIT_WA_PREFIX__}ha-dropdown-item`;

  public get anchorElement(): HTMLButtonElement | HaIconButton | undefined {
    // @ts-ignore Allow to set an anchor element on popup
    return this.popup?.anchor as HTMLButtonElement | HaIconButton | undefined;
  }

  public set anchorElement(
    element: HTMLButtonElement | HaIconButton | undefined
  ) {
    // @ts-ignore Allow to get the current anchor element from popup
    if (!this.popup) {
      return;
    }

    // @ts-ignore
    if (this.popup.anchor && this.popup.anchor.localName === `${__KIT_WA_PREFIX__}ha-icon-button`) {
      // @ts-ignore
      (this.popup.anchor as HaIconButton).selected = false;
    }

    // @ts-ignore Allow to get the current anchor element from popup
    this.popup.anchor = element;
  }

  /** Get the slotted trigger button, a <wa-button> or <button> element */
  // @ts-ignore Override parent method to be able to use alternative anchor
  // eslint-disable-next-line @typescript-eslint/naming-convention
  private override getTrigger(): HTMLButtonElement | HaIconButton | null {
    if (this.anchorElement) {
      return this.anchorElement;
    }
    // @ts-ignore fallback to default trigger slot if no anchorElement is set
    return super.getTrigger();
  }

  // @ts-ignore
  // eslint-disable-next-line @typescript-eslint/naming-convention
  private override async showMenu() {
    // @ts-ignore
    await super.showMenu();
    const triggerElement = this.getTrigger();
    if (triggerElement && triggerElement.localName === `${__KIT_WA_PREFIX__}ha-icon-button`) {
      (triggerElement as HaIconButton).selected = true;
    }
  }

  // @ts-ignore
  // eslint-disable-next-line @typescript-eslint/naming-convention
  private override async hideMenu() {
    const triggerElement = this.getTrigger();
    if (triggerElement && triggerElement.localName === `${__KIT_WA_PREFIX__}ha-icon-button`) {
      (triggerElement as HaIconButton).selected = false;
    }
    // @ts-ignore
    await super.hideMenu();
  }

  static get styles(): CSSResultGroup {
    return [
      Dropdown.styles,
      css`
        :host {
          font-size: var(--ha-dropdown-font-size, var(--ha-font-size-m));
          --wa-color-surface-raised: var(
            --card-background-color,
            var(--ha-dialog-surface-background, var(--mdc-theme-surface, #fff)),
          );
        }

        #menu {
          padding: var(--ha-space-1);
          --auto-size-available-width: calc(
            var(--safe-width, 100vw) - var(--ha-space-5)
          );
        }
        wa-popup::part(popup) {
          z-index: 200;
        }

        /* The auto size ignores safe areas, so a long menu could end up
           behind the Android navigation bar or the notch. */
        wa-popup[data-current-placement^="bottom"] #menu {
          max-height: calc(
            var(--auto-size-available-height) - var(
                --safe-area-inset-bottom,
                0px
              )
          ) !important;
        }
        wa-popup[data-current-placement^="top"] #menu {
          max-height: calc(
            var(--auto-size-available-height) - var(--safe-area-inset-top, 0px)
          ) !important;
        }
      `,
    ];
  }
}
decorate([property({ attribute: false })], HaDropdown.prototype, "dropdownTag");
decorate([property({ attribute: false })], HaDropdown.prototype, "dropdownItemTag");
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-dropdown`)) customElements.define(`${__KIT_WA_PREFIX__}ha-dropdown`, HaDropdown);

declare global {
  interface HTMLElementTagNameMap {
    "ha-dropdown": HaDropdown;
  }
}
