// Test setup (from ha-integration-kit; do not edit, `mise run kit:update` replaces
// frontend/test/kit/), loaded before every frontend test (vite.config.ts).
//
// happy-dom has no ElementInternals, which every Web Awesome form control uses (labels, form
// values, validity, custom states). This stand-in keeps them working in tests: values and
// validity are kept, never submitted; browsers have the real thing.

class TestElementInternals {
  form = null;
  labels: Element[] = [];
  states = new Set<string>();
  validationMessage = "";
  willValidate = true;
  validity: Partial<ValidityState> = { valid: true };
  value: unknown = null;

  constructor(readonly shadowRoot: ShadowRoot | null) {}

  setFormValue(value: unknown): void {
    this.value = value;
  }

  setValidity(flags: Partial<ValidityState> = {}, message = ""): void {
    const invalid = Object.values(flags).some(Boolean);
    this.validity = { ...flags, valid: !invalid };
    this.validationMessage = invalid ? message : "";
  }

  checkValidity(): boolean {
    return Boolean(this.validity.valid);
  }

  reportValidity(): boolean {
    return this.checkValidity();
  }
}

if (!("attachInternals" in HTMLElement.prototype)) {
  Object.defineProperty(HTMLElement.prototype, "attachInternals", {
    configurable: true,
    value(this: HTMLElement) {
      return new TestElementInternals(this.shadowRoot);
    },
  });
}
