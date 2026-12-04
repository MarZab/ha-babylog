// Home Assistant's elements behind small kit elements (from ha-integration-kit; do not edit,
// `mise run kit:update` replaces frontend/src/kit/). Each draws Home Assistant's own element
// when the page has it (a panel's page does: Home Assistant's frontend defines them), a native
// one otherwise (tests, a page of our own, ha-textarea until some page loads it). They behave
// like their native counterparts: read `.value` / `.checked` in `input` and `change` listeners.
// Panels use them through the typed functions in ui.ts.
//
// Home Assistant frontend 20261125's elements: ha-icon-button (.path, .label, .disabled),
// ha-input and ha-textarea (.value, .label, .hint, .placeholder, .type, .disabled, .required,
// .readonly; input and change events), ha-switch and ha-checkbox (webawesome: .checked,
// .disabled, label in the default slot, change event), ha-dialog (.open, .headerTitle,
// .width; footer slot; closed event), ha-alert (alert-type, .title, dismissable,
// alert-dismissed-clicked), ha-icon (.icon "mdi:...") and ha-svg-icon (.path).

import { css, html, LitElement, nothing, type PropertyValues } from "lit";

import { defineKit } from "./tags.js";

/** Re-render once Home Assistant defines `tag` (its frontend loads elements as pages need them). */
function whenDefined(el: LitElement, tag: string): void {
  if (!customElements.get(tag)) {
    void customElements.whenDefined(tag).then(() => el.requestUpdate());
  }
}

/** An event from the element inside stops there; the kit element sends its own, like a native one. */
function relay(host: HTMLElement, e: Event, type: "input" | "change"): void {
  e.stopPropagation();
  host.dispatchEvent(new Event(type, { bubbles: true, composed: type === "input" }));
}

/** Home Assistant's own events (selected, closed, ...) bubble out of every shadow root: a kit
 * element handles them and stops them there, so the panel only gets the kit element's events. */
function own(e: Event): void {
  e.stopPropagation();
}

const svg = (path: string) =>
  html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d=${path}></path></svg>`;

const field = css`
  :host {
    display: inline-block;
  }
  :host([hidden]) {
    display: none;
  }
  ha-input,
  ha-textarea,
  label.native {
    width: 100%;
  }
  label.native {
    display: flex;
    flex-direction: column;
    gap: 4px;
    color: var(--secondary-text-color);
    font-size: 0.85em;
  }
  input,
  textarea {
    font: inherit;
    font-size: 1rem;
    padding: 8px;
    border-radius: 6px;
    border: 1px solid var(--divider-color);
    background: var(--card-background-color, var(--primary-background-color));
    color: var(--primary-text-color);
  }
  .hint {
    font-size: 0.85em;
    color: var(--secondary-text-color);
  }
  :host([appearance="outlined"]) input {
    height: 32px;
    box-sizing: border-box;
    padding: 0 8px;
  }
`;

// --- icon -----------------------------------------------------------------------------------

export class KitIcon extends LitElement {
  static properties = { path: { type: String }, icon: { type: String } };
  /** An SVG path (24x24), as @mdi/js exports them. */
  declare path: string;
  /** An icon name ("mdi:calendar"): only Home Assistant draws these, natively it is empty. */
  declare icon: string;

  constructor() {
    super();
    this.path = "";
    this.icon = "";
  }

  static styles = css`
    :host {
      display: inline-flex;
      width: var(--kit-icon-size, 24px);
      height: var(--kit-icon-size, 24px);
      --mdc-icon-size: var(--kit-icon-size, 24px);
    }
    svg {
      width: 100%;
      height: 100%;
      fill: currentColor;
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    whenDefined(this, this.icon ? "ha-icon" : "ha-svg-icon");
  }

  render() {
    if (this.icon) {
      return customElements.get("ha-icon") ? html`<ha-icon .icon=${this.icon}></ha-icon>` : nothing;
    }
    return customElements.get("ha-svg-icon")
      ? html`<ha-svg-icon .path=${this.path}></ha-svg-icon>`
      : svg(this.path);
  }
}

// --- icon button ----------------------------------------------------------------------------

export class KitIconButton extends LitElement {
  static shadowRootOptions: ShadowRootInit = { ...LitElement.shadowRootOptions, delegatesFocus: true };
  static properties = {
    path: { type: String },
    label: { type: String },
    disabled: { type: Boolean, reflect: true },
    pressed: { attribute: false },
    popup: { type: String },
  };
  declare path: string;
  /** What it does: the tooltip and what a screen reader says. */
  declare label: string;
  declare disabled: boolean;
  /** A toggle's state (aria-pressed); undefined: not a toggle. */
  declare pressed: boolean | undefined;
  /** What it opens (aria-haspopup): "menu", "dialog", "listbox". */
  declare popup: PopupKind | undefined;

  constructor() {
    super();
    this.path = "";
    this.label = "";
    this.disabled = false;
    this.pressed = undefined;
    this.popup = undefined;
    this.addEventListener(
      "click",
      (e) => {
        if (this.disabled) e.stopImmediatePropagation();
      },
      { capture: true },
    );
  }

  static styles = css`
    :host {
      display: inline-flex;
      color: var(--secondary-text-color);
    }
    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 40px;
      height: 40px;
      padding: 8px;
      border: 0;
      border-radius: 50%;
      background: none;
      color: inherit;
      cursor: pointer;
    }
    button:hover {
      background: rgb(127 127 127 / 12%);
    }
    button:disabled {
      opacity: 0.4;
      cursor: default;
    }
    svg {
      width: 24px;
      height: 24px;
      fill: currentColor;
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    whenDefined(this, "ha-icon-button");
  }

  get native(): boolean {
    return !customElements.get("ha-icon-button");
  }

  render() {
    if (!this.native) {
      // ha-icon-button puts both on its inner <button> (set as properties)
      return html`<ha-icon-button
        .path=${this.path}
        .label=${this.label}
        .disabled=${this.disabled}
        .ariaPressed=${this.pressed === undefined ? undefined : String(this.pressed)}
        .ariaHasPopup=${this.popup}
      ></ha-icon-button>`;
    }
    return html`<button
      aria-label=${this.label}
      title=${this.label}
      aria-pressed=${this.pressed === undefined ? nothing : String(this.pressed)}
      aria-haspopup=${this.popup ?? nothing}
      ?disabled=${this.disabled}
    >
      ${svg(this.path)}
    </button>`;
  }
}

export type PopupKind = "menu" | "dialog" | "listbox" | "tree" | "grid";

// --- text fields ----------------------------------------------------------------------------

/** material: Home Assistant's filled field, 56 px high (the default); outlined: a bordered
 * one, 32 px high without a label: for a toolbar or a search box. */
export type FieldAppearance = "material" | "outlined";

export type InputType =
  | "text"
  | "number"
  | "email"
  | "password"
  | "search"
  | "tel"
  | "url"
  | "date"
  | "time"
  | "datetime-local"
  | "color";

class TextField extends LitElement {
  static shadowRootOptions: ShadowRootInit = { ...LitElement.shadowRootOptions, delegatesFocus: true };
  static properties = {
    value: { type: String },
    label: { type: String },
    hint: { type: String },
    placeholder: { type: String },
    disabled: { type: Boolean, reflect: true },
    required: { type: Boolean },
    readonly: { type: Boolean },
    autocomplete: { type: String },
    spellcheck: { type: Boolean },
  };
  declare value: string;
  declare label: string;
  declare hint: string;
  declare placeholder: string;
  declare disabled: boolean;
  declare required: boolean;
  declare readonly: boolean;
  /** The browser's autofill ("off", "email", "name", ...); undefined: the browser decides. */
  declare autocomplete: string | undefined;
  declare spellcheck: boolean;

  protected readonly haTag: string = "ha-input";

  constructor() {
    super();
    this.value = "";
    this.label = "";
    this.hint = "";
    this.placeholder = "";
    this.disabled = false;
    this.required = false;
    this.readonly = false;
    this.autocomplete = undefined;
    this.spellcheck = true;
  }

  static styles = field;

  connectedCallback(): void {
    super.connectedCallback();
    whenDefined(this, this.haTag);
  }

  get native(): boolean {
    return !customElements.get(this.haTag);
  }

  protected take(e: Event, type: "input" | "change"): void {
    this.value = (e.target as HTMLInputElement).value ?? "";
    relay(this, e, type);
  }

  focus(): void {
    (this.shadowRoot?.querySelector("ha-input, ha-textarea, input, textarea") as HTMLElement | null)?.focus();
  }
}

export class KitInput extends TextField {
  static properties = {
    ...TextField.properties,
    type: { type: String },
    min: { type: String },
    max: { type: String },
    step: { type: String },
    appearance: { type: String, reflect: true },
  };
  declare type: InputType;
  declare appearance: FieldAppearance;
  /** For number, date and time fields (min="1", max="2026-12-31"). */
  declare min: string | undefined;
  declare max: string | undefined;
  declare step: string | undefined;

  constructor() {
    super();
    this.type = "text";
    this.min = undefined;
    this.max = undefined;
    this.step = undefined;
    this.appearance = "material";
  }

  render() {
    if (!this.native) {
      return html`<ha-input
        .value=${this.value}
        .label=${this.label}
        .hint=${this.hint}
        .placeholder=${this.placeholder}
        .type=${this.type}
        .disabled=${this.disabled}
        .required=${this.required}
        .readonly=${this.readonly}
        .min=${this.min}
        .max=${this.max}
        .step=${this.step}
        .autocomplete=${this.autocomplete}
        .spellcheck=${this.spellcheck}
        appearance=${this.appearance}
        @input=${(e: Event) => this.take(e, "input")}
        @change=${(e: Event) => this.take(e, "change")}
      ></ha-input>`;
    }
    return html`<label class="native"
      >${this.label}
      <input
        .value=${this.value}
        type=${this.type}
        placeholder=${this.placeholder || nothing}
        min=${this.min ?? nothing}
        max=${this.max ?? nothing}
        step=${this.step ?? nothing}
        autocomplete=${this.autocomplete ?? nothing}
        spellcheck=${this.spellcheck ? "true" : "false"}
        ?disabled=${this.disabled}
        ?required=${this.required}
        ?readonly=${this.readonly}
        @input=${(e: Event) => this.take(e, "input")}
        @change=${(e: Event) => this.take(e, "change")}
      />
      ${this.hint ? html`<span class="hint">${this.hint}</span>` : nothing}
    </label>`;
  }
}

export class KitTextarea extends TextField {
  static properties = { ...TextField.properties, rows: { type: Number } };
  declare rows: number;
  protected readonly haTag: string = "ha-textarea";

  constructor() {
    super();
    this.rows = 3;
  }

  render() {
    if (!this.native) {
      return html`<ha-textarea
        .value=${this.value}
        .label=${this.label}
        .hint=${this.hint}
        .placeholder=${this.placeholder}
        .rows=${this.rows}
        .disabled=${this.disabled}
        .required=${this.required}
        .readonly=${this.readonly}
        .autocomplete=${this.autocomplete}
        .spellcheck=${this.spellcheck}
        @input=${(e: Event) => this.take(e, "input")}
        @change=${(e: Event) => this.take(e, "change")}
      ></ha-textarea>`;
    }
    return html`<label class="native"
      >${this.label}
      <textarea
        .value=${this.value}
        rows=${this.rows}
        placeholder=${this.placeholder || nothing}
        autocomplete=${this.autocomplete ?? nothing}
        spellcheck=${this.spellcheck ? "true" : "false"}
        ?disabled=${this.disabled}
        ?required=${this.required}
        ?readonly=${this.readonly}
        @input=${(e: Event) => this.take(e, "input")}
        @change=${(e: Event) => this.take(e, "change")}
      ></textarea>
      ${this.hint ? html`<span class="hint">${this.hint}</span>` : nothing}
    </label>`;
  }
}

// --- switch and checkbox --------------------------------------------------------------------

class Toggle extends LitElement {
  static properties = {
    checked: { type: Boolean, reflect: true },
    disabled: { type: Boolean, reflect: true },
  };
  declare checked: boolean;
  declare disabled: boolean;

  protected readonly haTag: string = "ha-switch";

  constructor() {
    super();
    this.checked = false;
    this.disabled = false;
  }

  static styles = css`
    :host {
      display: inline-flex;
    }
    label {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    whenDefined(this, this.haTag);
  }

  get native(): boolean {
    return !customElements.get(this.haTag);
  }

  protected take(e: Event): void {
    this.checked = (e.target as HTMLInputElement).checked;
    relay(this, e, "change");
  }

  protected nativeToggle(role: "switch" | typeof nothing = nothing) {
    return html`<label
      ><input
        type="checkbox"
        role=${role}
        .checked=${this.checked}
        ?disabled=${this.disabled}
        @change=${(e: Event) => this.take(e)}
      /><slot></slot
    ></label>`;
  }
}

export class KitSwitch extends Toggle {
  render() {
    if (!this.native) {
      return html`<ha-switch
        .checked=${this.checked}
        .disabled=${this.disabled}
        @change=${(e: Event) => this.take(e)}
        ><slot></slot
      ></ha-switch>`;
    }
    return this.nativeToggle("switch");
  }
}

export class KitCheckbox extends Toggle {
  protected readonly haTag: string = "ha-checkbox";

  render() {
    if (!this.native) {
      return html`<ha-checkbox
        .checked=${this.checked}
        .disabled=${this.disabled}
        @change=${(e: Event) => this.take(e)}
        ><slot></slot
      ></ha-checkbox>`;
    }
    return this.nativeToggle();
  }
}

// --- alert ----------------------------------------------------------------------------------

export type AlertType = "info" | "warning" | "error" | "success";

export class KitAlert extends LitElement {
  static properties = {
    type: { type: String },
    heading: { type: String },
    dismissable: { type: Boolean },
  };
  declare type: AlertType;
  declare heading: string;
  /** Shows a close button; it sends `dismiss`. */
  declare dismissable: boolean;

  constructor() {
    super();
    this.type = "info";
    this.heading = "";
    this.dismissable = false;
  }

  static styles = css`
    :host {
      display: block;
    }
    .native {
      display: flex;
      gap: 8px;
      align-items: flex-start;
      padding: 8px 12px;
      border-radius: 8px;
      border-left: 4px solid var(--kit-alert-color);
      background: color-mix(in srgb, var(--kit-alert-color) 12%, transparent);
      color: var(--primary-text-color);
    }
    .native.info {
      --kit-alert-color: var(--info-color, #039be5);
    }
    .native.warning {
      --kit-alert-color: var(--warning-color, #ffa600);
    }
    .native.error {
      --kit-alert-color: var(--error-color, #db4437);
    }
    .native.success {
      --kit-alert-color: var(--success-color, #43a047);
    }
    .body {
      flex: 1;
    }
    .title {
      font-weight: 500;
    }
    button {
      border: 0;
      background: none;
      color: inherit;
      cursor: pointer;
      font: inherit;
    }
  `;

  private observer?: MutationObserver;

  connectedCallback(): void {
    super.connectedCallback();
    whenDefined(this, "ha-alert");
    // Whether it has an action decides how ha-alert is drawn: watch the children.
    this.observer = new MutationObserver(() => this.requestUpdate());
    this.observer.observe(this, { childList: true });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.observer?.disconnect();
  }

  /** An action given (a child in slot="action"): ha-alert's own close button then gives way. */
  private get hasAction(): boolean {
    return this.querySelector(':scope > [slot="action"]') !== null;
  }

  get native(): boolean {
    return !customElements.get("ha-alert");
  }

  private dismiss(): void {
    this.dispatchEvent(new Event("dismiss"));
  }

  render() {
    if (!this.native) {
      return html`<ha-alert
        alert-type=${this.type}
        .title=${this.heading}
        .dismissable=${this.dismissable}
        @alert-dismissed-clicked=${(e: Event) => {
          own(e);
          this.dismiss();
        }}
        ><slot></slot>${this.hasAction
          ? html`<slot name="action" slot="action"></slot>`
          : nothing}</ha-alert
      >`;
    }
    return html`<div class="native ${this.type}" role="alert">
      <div class="body">
        ${this.heading ? html`<div class="title">${this.heading}</div>` : nothing}<slot></slot>
      </div>
      <slot name="action"></slot>
      ${this.dismissable
        ? html`<button aria-label="Dismiss" @click=${() => this.dismiss()}>✕</button>`
        : nothing}
    </div>`;
  }
}

// --- dialog ---------------------------------------------------------------------------------

export type DialogWidth = "small" | "medium" | "large" | "full";

export class KitDialog extends LitElement {
  static properties = {
    open: { type: Boolean, reflect: true },
    heading: { type: String },
    width: { type: String },
  };
  declare open: boolean;
  declare heading: string;
  declare width: DialogWidth;

  constructor() {
    super();
    this.open = false;
    this.heading = "";
    this.width = "medium";
  }

  static styles = css`
    dialog {
      border: 0;
      border-radius: 12px;
      padding: 0;
      min-width: min(360px, 90vw);
      max-width: 90vw;
      background: var(--card-background-color, #fff);
      color: var(--primary-text-color);
    }
    dialog.small {
      width: 360px;
    }
    dialog.medium {
      width: 560px;
    }
    dialog.large {
      width: 720px;
    }
    dialog.full {
      width: 100vw;
      height: 100vh;
    }
    dialog::backdrop {
      background: rgb(0 0 0 / 32%);
    }
    header {
      display: flex;
      align-items: center;
    }
    .close {
      margin: 8px 8px 0 auto;
      width: 40px;
      height: 40px;
      padding: 8px;
      border: 0;
      border-radius: 50%;
      background: none;
      color: var(--secondary-text-color);
      cursor: pointer;
    }
    .close svg {
      width: 24px;
      height: 24px;
      fill: currentColor;
    }
    h2 {
      margin: 0;
      padding: 16px 24px 8px;
      font-size: 1.25rem;
      font-weight: 500;
    }
    .content {
      padding: 8px 24px 16px;
    }
    .footer {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      padding: 8px 16px 16px;
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    whenDefined(this, "ha-dialog");
  }

  get native(): boolean {
    return !customElements.get("ha-dialog");
  }

  /** Closed by the user (Escape, outside it, its close button): `open` follows, then `close`. */
  private closed(e: Event): void {
    own(e);
    // Only its own: a dialog or picker inside it closing sends `closed` through here too.
    if (e.target !== e.currentTarget || !this.open) return;
    this.open = false;
    this.dispatchEvent(new Event("close"));
  }

  protected updated(changed: PropertyValues<this>): void {
    const dialog = this.shadowRoot?.querySelector("dialog");
    if (!dialog || !changed.has("open")) return;
    if (this.open && !dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    if (!this.open && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
  }

  render() {
    if (!this.native) {
      return html`<ha-dialog
        .open=${this.open}
        .headerTitle=${this.heading}
        .accessibleLabel=${this.heading || undefined}
        width=${this.width}
        @closed=${(e: Event) => this.closed(e)}
        @opened=${own}
        @after-show=${own}
        ><slot></slot><slot name="footer" slot="footer"></slot
      ></ha-dialog>`;
    }
    return html`<dialog
      class=${this.width}
      aria-labelledby=${this.heading ? "heading" : nothing}
      closedby="any"
      @close=${(e: Event) => this.closed(e)}
    >
      <header>
        ${this.heading ? html`<h2 id="heading">${this.heading}</h2>` : nothing}
        <button
          class="close"
          aria-label="Close"
          @click=${() => this.shadowRoot?.querySelector("dialog")?.close()}
        >
          ${svg("M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z")}
        </button>
      </header>
      <div class="content"><slot></slot></div>
      <div class="footer"><slot name="footer"></slot></div>
    </dialog>`;
  }
}

defineKit("icon", KitIcon);
defineKit("icon-button", KitIconButton);
defineKit("input", KitInput);
defineKit("textarea", KitTextarea);
defineKit("switch", KitSwitch);
defineKit("checkbox", KitCheckbox);
defineKit("alert", KitAlert);
defineKit("dialog", KitDialog);
