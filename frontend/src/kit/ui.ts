// Home Assistant's elements as typed functions (from ha-integration-kit; do not edit,
// `mise run kit:update` replaces frontend/src/kit/). Props are checked by tsc, which property
// bindings in an html`` template are not; each returns a template with the kit element
// (elements.ts, controls.ts) that draws Home Assistant's own element, or a native one. The
// elements are registered under the integration's own names (tags.ts): style and find them by
// their class, kit-input, kit-button, ... (plus any `class` you give).
//
//   html`${Select({ label: "Shelf", value: this.shelf, options, onChange: (v) => (this.shelf = v) })}
//        ${Input({ label: "Name", value: this.name, onInput: (v) => (this.name = v) })}
//        ${Switch({ checked: this.shown, onChange: (on) => (this.shown = on) }, "Shown")}
//        ${Button({ variant: "primary", disabled: !this.dirty, onClick: () => this.save() }, "Save")}`

import { html, nothing, type TemplateResult } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";
import { html as tagged, type StaticValue, unsafeStatic } from "lit/static-html.js";

import { type ButtonVariant, type SelectOption } from "./controls.js";
import "./controls.js";
import {
  type AlertType,
  type DialogWidth,
  type FieldAppearance,
  type InputType,
  type KitCheckbox,
  type KitInput,
  type KitSwitch,
  type KitTextarea,
  type PopupKind,
} from "./elements.js";
import "./elements.js";
import { tagName } from "./tags.js";

/** The kit elements under this integration's names (tags.ts). */
const TAG: Record<string, StaticValue> = Object.fromEntries(
  ["button", "icon-button", "icon", "select", "input", "textarea", "switch", "checkbox", "alert", "dialog"].map(
    (name) => [name, unsafeStatic(tagName(name))],
  ),
);

/** Every kit element has the class kit-<name> (kit-input, kit-button) besides the caller's, the
 * same in every integration: style and find them by it, never by tag name. */
export const classes = (name: string, extra?: string): string =>
  extra ? `kit-${name} ${extra}` : `kit-${name}`;

/** What a function puts inside its element: text, templates, or nothing. */
export type Children = unknown;

/** Props every function takes. */
export interface Common {
  /** Classes on the kit element, for the panel's own CSS. */
  class?: string;
  id?: string;
  /** Hides it (display: none) without taking it out of the template. */
  hidden?: boolean;
}

export interface ButtonProps extends Common {
  /** primary: the page's main action; plain (default): a quiet one; danger: removes something. */
  variant?: ButtonVariant;
  disabled?: boolean;
  onClick?: (e: MouseEvent) => void;
}

export function Button(props: ButtonProps, ...children: Children[]): TemplateResult {
  return tagged`<${TAG["button"]}
    class=${classes("button", props.class)}
    id=${ifDefined(props.id)}
    ?hidden=${props.hidden ?? false}
    variant=${props.variant ?? "plain"}
    ?disabled=${props.disabled ?? false}
    @click=${props.onClick ?? nothing}
    >${children}</${TAG["button"]}
  >`;
}

export interface IconButtonProps extends Common {
  /** An SVG path (24x24), as @mdi/js exports them. */
  path: string;
  /** What it does: the tooltip and what a screen reader says. */
  label: string;
  disabled?: boolean;
  /** A toggle: whether it is on (aria-pressed). Leave out for a plain button. */
  pressed?: boolean;
  /** What it opens (aria-haspopup): "menu", "dialog", "listbox". */
  popup?: PopupKind;
  onClick?: (e: MouseEvent) => void;
}

export function IconButton(props: IconButtonProps): TemplateResult {
  return tagged`<${TAG["icon-button"]}
    class=${classes("icon-button", props.class)}
    id=${ifDefined(props.id)}
    ?hidden=${props.hidden ?? false}
    .path=${props.path}
    .label=${props.label}
    ?disabled=${props.disabled ?? false}
    .pressed=${props.pressed}
    .popup=${props.popup}
    @click=${props.onClick ?? nothing}
  ></${TAG["icon-button"]}>`;
}

export type IconProps = Common & ({ path: string; icon?: never } | { icon: string; path?: never });

/** An icon: `path` (an SVG path) everywhere, `icon` ("mdi:calendar") only in Home Assistant. */
export function Icon(props: IconProps): TemplateResult {
  return tagged`<${TAG["icon"]}
    class=${classes("icon", props.class)}
    id=${ifDefined(props.id)}
    ?hidden=${props.hidden ?? false}
    .path=${props.path ?? ""}
    .icon=${props.icon ?? ""}
  ></${TAG["icon"]}>`;
}

export interface SelectProps<V extends string = string> extends Common {
  label?: string;
  value: V;
  options: (SelectOption & { value: V })[];
  disabled?: boolean;
  onChange?: (value: V) => void;
}

export function Select<V extends string = string>(props: SelectProps<V>): TemplateResult {
  return tagged`<${TAG["select"]}
    class=${classes("select", props.class)}
    id=${ifDefined(props.id)}
    ?hidden=${props.hidden ?? false}
    .label=${props.label ?? ""}
    .value=${props.value}
    .options=${props.options}
    ?disabled=${props.disabled ?? false}
    @change=${(e: CustomEvent<{ value: V }>) => props.onChange?.(e.detail.value)}
  ></${TAG["select"]}>`;
}

interface FieldProps extends Common {
  label?: string;
  value: string;
  hint?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  readonly?: boolean;
  /** The browser's autofill: "off" for a search or a regular expression, "email", ... */
  autocomplete?: string;
  /** false: no spelling marks (addresses, codes, patterns). */
  spellcheck?: boolean;
  /** On every keystroke. */
  onInput?: (value: string) => void;
  /** When the user is done (Enter, leaving the field). */
  onChange?: (value: string) => void;
}

export interface InputProps extends FieldProps {
  type?: InputType;
  /** For number, date and time fields: min: 1, max: "2026-12-31", step: 0.5. */
  min?: number | string;
  max?: number | string;
  step?: number | string;
  /** "outlined": bordered and 32 px high without a label, for a toolbar or a search box;
   * "material" (default): Home Assistant's filled 56 px field. */
  appearance?: FieldAppearance;
}

const text = (v: number | string | undefined) => (v === undefined ? undefined : String(v));

const fieldValue = (e: Event) => (e.currentTarget as KitInput | KitTextarea).value;

export function Input(props: InputProps): TemplateResult {
  return tagged`<${TAG["input"]}
    class=${classes("input", props.class)}
    id=${ifDefined(props.id)}
    ?hidden=${props.hidden ?? false}
    .type=${props.type ?? "text"}
    .label=${props.label ?? ""}
    .value=${props.value}
    .hint=${props.hint ?? ""}
    .placeholder=${props.placeholder ?? ""}
    ?disabled=${props.disabled ?? false}
    .required=${props.required ?? false}
    .readonly=${props.readonly ?? false}
    .autocomplete=${props.autocomplete}
    .spellcheck=${props.spellcheck ?? true}
    .min=${text(props.min)}
    .max=${text(props.max)}
    .step=${text(props.step)}
    .appearance=${props.appearance ?? "material"}
    @input=${(e: Event) => props.onInput?.(fieldValue(e))}
    @change=${(e: Event) => props.onChange?.(fieldValue(e))}
  ></${TAG["input"]}>`;
}

export interface TextareaProps extends FieldProps {
  rows?: number;
}

export function Textarea(props: TextareaProps): TemplateResult {
  return tagged`<${TAG["textarea"]}
    class=${classes("textarea", props.class)}
    id=${ifDefined(props.id)}
    ?hidden=${props.hidden ?? false}
    .rows=${props.rows ?? 3}
    .label=${props.label ?? ""}
    .value=${props.value}
    .hint=${props.hint ?? ""}
    .placeholder=${props.placeholder ?? ""}
    ?disabled=${props.disabled ?? false}
    .required=${props.required ?? false}
    .readonly=${props.readonly ?? false}
    .autocomplete=${props.autocomplete}
    .spellcheck=${props.spellcheck ?? true}
    @input=${(e: Event) => props.onInput?.(fieldValue(e))}
    @change=${(e: Event) => props.onChange?.(fieldValue(e))}
  ></${TAG["textarea"]}>`;
}

export interface ToggleProps extends Common {
  checked: boolean;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
}

const toggled = (e: Event) => (e.currentTarget as KitSwitch | KitCheckbox).checked;

/** A switch: for a setting that applies at once. Children are its label. */
export function Switch(props: ToggleProps, ...children: Children[]): TemplateResult {
  return tagged`<${TAG["switch"]}
    class=${classes("switch", props.class)}
    id=${ifDefined(props.id)}
    ?hidden=${props.hidden ?? false}
    .checked=${props.checked}
    ?disabled=${props.disabled ?? false}
    @change=${(e: Event) => props.onChange?.(toggled(e))}
    >${children}</${TAG["switch"]}
  >`;
}

/** A checkbox: for a choice saved later, or one of several. Children are its label. */
export function Checkbox(props: ToggleProps, ...children: Children[]): TemplateResult {
  return tagged`<${TAG["checkbox"]}
    class=${classes("checkbox", props.class)}
    id=${ifDefined(props.id)}
    ?hidden=${props.hidden ?? false}
    .checked=${props.checked}
    ?disabled=${props.disabled ?? false}
    @change=${(e: Event) => props.onChange?.(toggled(e))}
    >${children}</${TAG["checkbox"]}
  >`;
}

export interface AlertProps extends Common {
  type?: AlertType;
  title?: string;
  /** A close button; onDismiss runs when it is pressed. */
  onDismiss?: () => void;
  /** A button or link on the alert's end. */
  action?: Children;
}

export function Alert(props: AlertProps, ...children: Children[]): TemplateResult {
  return tagged`<${TAG["alert"]}
    class=${classes("alert", props.class)}
    id=${ifDefined(props.id)}
    ?hidden=${props.hidden ?? false}
    .type=${props.type ?? "info"}
    .heading=${props.title ?? ""}
    .dismissable=${props.onDismiss !== undefined}
    @dismiss=${() => props.onDismiss?.()}
    >${children}${props.action !== undefined
      ? html`<span slot="action">${props.action}</span>`
      : nothing}</${TAG["alert"]}
  >`;
}

export interface DialogProps extends Common {
  open: boolean;
  title?: string;
  width?: DialogWidth;
  /** The user closed it (Escape, outside it, its close button): set open to false. */
  onClose: () => void;
  /** Its buttons, at the bottom. */
  footer?: Children;
}

export function Dialog(props: DialogProps, ...children: Children[]): TemplateResult {
  return tagged`<${TAG["dialog"]}
    class=${classes("dialog", props.class)}
    id=${ifDefined(props.id)}
    ?hidden=${props.hidden ?? false}
    .open=${props.open}
    .heading=${props.title ?? ""}
    .width=${props.width ?? "medium"}
    @close=${() => props.onClose()}
    >${children}${props.footer !== undefined
      ? html`<div slot="footer">${props.footer}</div>`
      : nothing}</${TAG["dialog"]}
  >`;
}
