// Home Assistant's <ha-select> for panels (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/components/ha-select.ts (Apache-2.0, https://github.com/home-assistant/frontend): its own
// code, with decorators applied as calls, the kit's import paths and the integration's element
// names.

// @ts-nocheck: options as strings or objects, read without narrowing
import { css, html, LitElement, nothing } from "lit";
import { property, query, state } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import memoizeOne from "memoize-one";
import { fireEvent } from "./internal/fire_event.js";
import "./dropdown.js";
import type { HaDropdownSelectEvent } from "./dropdown.js";
import "./dropdown-item.js";
import "./input-helper-text.js";
import "./picker-field.js";
import type { HaPickerField } from "./picker-field.js";
import "./svg-icon.js";
import { decorate } from "./internal/decorate.js";

declare const __KIT_WA_PREFIX__: string;

export interface HaSelectOption {
  value: string | number;
  label?: string;
  secondary?: string;
  iconPath?: string;
  disabled?: boolean;
}

/**
 * Event type for the ha-select component when an item is selected.
 * @param T - The type of the value of the selected item.
 * @param Clearable - Whether the select is clearable (allows undefined values).
 */
export type HaSelectSelectEvent<
  T = string,
  Clearable extends boolean = false,
> = CustomEvent<{
  value: Clearable extends true ? T | undefined : T;
}>;

export class HaSelect extends LitElement {
  public clearable = false;

  public options?:
    HaSelectOption[] | string[] | number[];

  public label?: string;

  public helper?: string;

  public value?: string | number;

  public required = false;

  public disabled = false;

  private _opened = false;

  private _triggerField!: HaPickerField;

  private _getValueLabel = memoizeOne(
    (
      options: HaSelectOption[] | string[] | number[] | undefined,
      value: string | number | undefined
    ) => {
      // just in case value is a number, convert it to string to avoid falsy value
      const valueStr = value !== undefined ? String(value) : undefined;
      if (!options || !valueStr) {
        return valueStr;
      }

      for (const option of options) {
        const simpleOption = ["string", "number"].includes(typeof option);
        if (
          (simpleOption && option === valueStr) ||
          (!simpleOption &&
            String((option as HaSelectOption).value) === valueStr)
        ) {
          return simpleOption
            ? option
            : (option as HaSelectOption).label ||
                (option as HaSelectOption).value;
        }
      }

      return valueStr;
    }
  );

  protected override render() {
    if (this.disabled) {
      return html`${this._renderField()}${this._renderHelper()}`;
    }

    return html`
      <ha-dropdown
        placement="bottom"
        @wa-select=${this._handleSelect}
        @wa-show=${this._handleShow}
        @wa-hide=${this._handleHide}
      >
        ${this._renderField()}
        ${
          this.options
            ? this.options.map((option) => {
                const simpleOption = ["string", "number"].includes(
                  typeof option
                );
                return html`
                  <ha-dropdown-item
                    .value=${simpleOption ? option : option.value}
                    .disabled=${simpleOption ? false : (option.disabled ?? false)}
                    .selected=${
                      this.value === (simpleOption ? option : option.value)
                    }
                  >
                    ${
                      option.iconPath
                        ? html`<ha-svg-icon
                            slot="icon"
                            .path=${option.iconPath}
                          ></ha-svg-icon>`
                        : nothing
                    }
                    <div class="content">
                      ${simpleOption ? option : option.label || option.value}
                      ${
                        option.secondary
                          ? html`<div class="secondary">
                              ${option.secondary}
                            </div>`
                          : nothing
                      }
                    </div>
                  </ha-dropdown-item>
                `;
              })
            : html`<slot></slot>`
        }
      </ha-dropdown>
      ${this._renderHelper()}
    `;
  }

  private _renderField() {
    const valueLabel = this._getValueLabel(this.options, this.value);

    return html`
      <ha-picker-field
        slot="trigger"
        type="button"
        class=${this._opened ? "opened" : ""}
        compact
        aria-label=${ifDefined(this.ariaLabel || this.label)}
        @clear=${this._clearValue}
        .label=${this.label}
        .value=${valueLabel}
        .required=${this.required}
        .disabled=${this.disabled}
        .hideClearIcon=${
          !this.clearable ||
          this.required ||
          this.disabled ||
          !String(this.value)
        }
      >
      </ha-picker-field>
    `;
  }

  private _renderHelper() {
    return this.helper
      ? html`<ha-input-helper-text>${this.helper}</ha-input-helper-text>`
      : nothing;
  }

  private _handleSelect(ev: HaDropdownSelectEvent<string | number>) {
    ev.stopPropagation();
    const value = ev.detail.item.value;
    if (value === this.value) {
      return;
    }
    fireEvent(this, "selected", { value });
  }

  private _clearValue(): void {
    if (this.disabled || !this.value) {
      return;
    }

    fireEvent(this, "selected", { value: undefined });
  }

  private _handleShow() {
    this.style.setProperty(
      "--select-menu-width",
      `${this._triggerField.offsetWidth}px`
    );
    this._opened = true;
  }

  private _handleHide() {
    this._opened = false;
  }

  static styles = css`
    :host {
      position: relative;
    }
    ha-picker-field.opened {
      --mdc-text-field-idle-line-color: var(--primary-color);
    }
    ha-dropdown-item .content {
      display: flex;
      gap: var(--ha-space-1);
      flex-direction: column;
    }

    ha-dropdown-item .secondary {
      font-size: var(--ha-font-size-s);
      color: var(--ha-color-text-secondary);
    }

    ha-dropdown::part(menu) {
      min-width: var(--select-menu-width);
    }

    ha-input-helper-text {
      display: block;
      margin: var(--ha-space-2) 0 0;
    }
  `;
}
decorate([property({ type: Boolean })], HaSelect.prototype, "clearable");
decorate([property({ attribute: false })], HaSelect.prototype, "options");
decorate([property()], HaSelect.prototype, "label");
decorate([property()], HaSelect.prototype, "helper");
decorate([property()], HaSelect.prototype, "value");
decorate([property({ type: Boolean })], HaSelect.prototype, "required");
decorate([property({ type: Boolean })], HaSelect.prototype, "disabled");
decorate([state()], HaSelect.prototype, "_opened");
decorate([query(`${__KIT_WA_PREFIX__}ha-picker-field`)], HaSelect.prototype, "_triggerField");
if (!customElements.get(`${__KIT_WA_PREFIX__}ha-select`)) customElements.define(`${__KIT_WA_PREFIX__}ha-select`, HaSelect);
declare global {
  interface HTMLElementTagNameMap {
    "ha-select": HaSelect;
  }

  interface HASSDomEvents {
    selected: { value: string | number | undefined };
  }
}
