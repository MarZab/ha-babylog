// Home Assistant's mixins/picker-mixin.ts, which the kit's elements use (from ha-integration-kit;
// do not edit, `mise run kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/mixins/picker-mixin.ts (Apache-2.0, https://github.com/home-assistant/frontend): its own
// code, with decorators applied as calls, the kit's import paths and the integration's element
// names.

import type { ReactiveElement } from "lit";
import { property } from "lit/decorators.js";
import type { Constructor } from "./types.js";
import type { PickerValueRenderer } from "../picker-field.js";
import { decorate } from "./decorate.js";

export const PickerMixin = <T extends Constructor<ReactiveElement>>(
  superClass: T
) => {
  class PickerFieldClass extends superClass {
    public disabled = false;

    public required = false;

    public icon?: string;

    public image?: string;

    public label?: string;

    public placeholder?: string;

    public helper?: string;

    public value?: string;

    public unknown = false;

    public unknownItemText?: string;

    public hideClearIcon = false;

    public valueRenderer?: PickerValueRenderer;
  }
  decorate([property({ type: Boolean })], PickerFieldClass.prototype, "disabled");
  decorate([property({ type: Boolean })], PickerFieldClass.prototype, "required");
  decorate([property()], PickerFieldClass.prototype, "icon");
  decorate([property()], PickerFieldClass.prototype, "image");
  decorate([property()], PickerFieldClass.prototype, "label");
  decorate([property()], PickerFieldClass.prototype, "placeholder");
  decorate([property()], PickerFieldClass.prototype, "helper");
  decorate([property()], PickerFieldClass.prototype, "value");
  decorate([property({ type: Boolean, reflect: true })], PickerFieldClass.prototype, "unknown");
  decorate([property({ attribute: "unknown-item-text" })], PickerFieldClass.prototype, "unknownItemText");
  decorate([property({ attribute: "hide-clear-icon", type: Boolean })], PickerFieldClass.prototype, "hideClearIcon");
  decorate([property({ attribute: false })], PickerFieldClass.prototype, "valueRenderer");
  return PickerFieldClass;
};
