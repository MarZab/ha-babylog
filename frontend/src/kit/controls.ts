// Form controls (from ha-integration-kit; do not edit, `mise run kit:update` replaces
// frontend/src/kit/): Home Assistant's own elements when the page has them (a panel's page does
// once Home Assistant's frontend has loaded them), native ones otherwise (tests, a page of our
// own). Panels use them through ui.ts's Select and Button, never by tag name:
//
//   html`${Select({ label: "Level", value: level, options, onChange: (v) => (this.level = v) })}
//        ${Button({ variant: "primary", disabled: !dirty, onClick: () => this.save() }, "Save")}`
//
// Home Assistant 2026.11's elements: ha-select (.options [{value, label, disabled}], .value,
// .label, .disabled; fires `selected` {value} and leaves its value to its owner) and ha-button
// (variant brand|neutral|danger, appearance accent|filled|plain). `mise run dev:panel` shows the
// panel with them.

import { css, html, LitElement, nothing } from "lit";

import { buttonStyles } from "./styles.js";
import { defineKit } from "./tags.js";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

/** Re-render once Home Assistant defines `tag` (its frontend loads elements as pages need them). */
function whenDefined(el: LitElement, tag: string): void {
  if (!customElements.get(tag)) {
    void customElements.whenDefined(tag).then(() => el.requestUpdate());
  }
}

export class KitSelect extends LitElement {
  static shadowRootOptions: ShadowRootInit = { ...LitElement.shadowRootOptions, delegatesFocus: true };
  static properties = {
    value: { type: String },
    options: { attribute: false },
    label: { type: String },
    disabled: { type: Boolean, reflect: true },
  };

  declare value: string;
  declare options: SelectOption[];
  declare label: string;
  declare disabled: boolean;

  constructor() {
    super();
    this.value = "";
    this.options = [];
    this.label = "";
    this.disabled = false;
  }

  static styles = css`
    :host {
      display: inline-block;
      min-width: 0;
    }
    ha-select,
    select {
      width: 100%;
    }
    select {
      font: inherit;
      padding: 6px;
      border-radius: 6px;
      border: 1px solid var(--divider-color);
      background: var(--card-background-color, var(--primary-background-color));
      color: var(--primary-text-color);
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    whenDefined(this, "ha-select");
  }

  /** Whether Home Assistant's select is drawn (it is once the page has it). */
  get native(): boolean {
    return !customElements.get("ha-select");
  }

  private pick(value: string): void {
    if (value === this.value) return;
    this.value = value;
    this.dispatchEvent(new CustomEvent("change", { detail: { value }, bubbles: true }));
  }

  protected updated(): void {
    // A native select's value is set once its options are there.
    const select = this.shadowRoot?.querySelector("select");
    if (select) select.value = this.value;
  }

  render() {
    if (!this.native) {
      return html`<ha-select
        .label=${this.label}
        .value=${this.value}
        .options=${this.options}
        .disabled=${this.disabled}
        @selected=${(e: CustomEvent<{ value?: string }>) => {
          e.stopPropagation(); // Home Assistant's event: the panel gets this element's change
          this.pick(e.detail.value ?? "");
        }}
      ></ha-select>`;
    }
    return html`<select
      aria-label=${this.label || nothing}
      ?disabled=${this.disabled}
      @change=${(e: Event) => this.pick((e.target as HTMLSelectElement).value)}
    >
      ${this.options.map(
        (option) =>
          html`<option value=${option.value} ?disabled=${option.disabled ?? false}>
            ${option.label}
          </option>`,
      )}
    </select>`;
  }
}

/** primary: the page's main action; plain: a quiet one; danger: removes something. */
export type ButtonVariant = "primary" | "plain" | "danger";

const HA_BUTTON: Record<ButtonVariant, { variant: string; appearance: string }> = {
  primary: { variant: "brand", appearance: "accent" },
  plain: { variant: "brand", appearance: "plain" },
  danger: { variant: "danger", appearance: "plain" },
};

export class KitButton extends LitElement {
  static shadowRootOptions: ShadowRootInit = { ...LitElement.shadowRootOptions, delegatesFocus: true };
  static properties = {
    variant: { type: String },
    disabled: { type: Boolean, reflect: true },
  };

  declare variant: ButtonVariant;
  declare disabled: boolean;

  constructor() {
    super();
    this.variant = "plain";
    this.disabled = false;
    // A disabled button's clicks never reach the listeners its owner put on it.
    this.addEventListener(
      "click",
      (e) => {
        if (this.disabled) e.stopImmediatePropagation();
      },
      { capture: true },
    );
  }

  static styles = [
    buttonStyles,
    css`
      :host {
        display: inline-block;
      }
      button.danger {
        font: inherit;
        font-weight: 500;
        padding: 8px 16px;
        border-radius: 18px;
        border: 0;
        cursor: pointer;
        background: none;
        color: var(--error-color);
      }
    `,
  ];

  connectedCallback(): void {
    super.connectedCallback();
    whenDefined(this, "ha-button");
  }

  get native(): boolean {
    return !customElements.get("ha-button");
  }

  render() {
    if (!this.native) {
      const look = HA_BUTTON[this.variant] ?? HA_BUTTON.plain;
      return html`<ha-button
        variant=${look.variant}
        appearance=${look.appearance}
        .disabled=${this.disabled}
        ><slot></slot
      ></ha-button>`;
    }
    return html`<button class=${this.variant} ?disabled=${this.disabled}><slot></slot></button>`;
  }
}

defineKit("select", KitSelect);
defineKit("button", KitButton);
