// Web Awesome's form fields in a panel (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/).
//
//   <wa-input label="Name" .value=${this.name} @input=${(ev: Event) => (this.name = valueOf(ev))}></wa-input>
//   <wa-select @change=${(ev: Event) => (this.kind = valueOf(ev))}>${options(KINDS)}</wa-select>
//   <wa-checkbox @change=${(ev: Event) => (this.on = checkedOf(ev))}>On</wa-checkbox>
//
// The elements are imported by the panel, one by one (wa-select and wa-option for options()).

import { html, type TemplateResult } from "lit";

/** A Web Awesome field (wa-input, wa-textarea, wa-select): its value (null while an input is
 * empty), and when it has rendered. */
export type Field = HTMLElement & { value: string | null; updateComplete: Promise<boolean> };

/** The value of the field an input or change event came from; "" while it is empty. */
export const valueOf = (ev: Event): string => (ev.target as Field | null)?.value ?? "";

/** Whether the checkbox or switch a change event came from is checked. */
export const checkedOf = (ev: Event): boolean =>
  Boolean((ev.target as (HTMLElement & { checked?: boolean }) | null)?.checked);

/** One choice of a wa-select. */
export interface Option {
  value: string;
  label: unknown;
  disabled?: boolean;
}

/** The <wa-option>s of a wa-select. */
export const options = (list: readonly Option[]): TemplateResult[] =>
  list.map(
    (o) => html`<wa-option value=${o.value} ?disabled=${Boolean(o.disabled)}>${o.label}</wa-option>`,
  );
