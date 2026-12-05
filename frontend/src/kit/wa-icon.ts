// The icon element for Web Awesome in panels and cards (from ha-integration-kit; do not edit,
// `mise run kit:update` replaces frontend/src/kit/). The kit's build uses it in place of Web
// Awesome's own icon element (tools/kit/scripts/webawesome.ts), so <wa-icon> fetches no icon
// files: a panel's own icons are @mdi/js paths, and Web Awesome's built-in icons (checkmarks,
// chevrons, close, ...) are its own, as in Home Assistant, loaded the first time one is drawn
// (a chunk of its own: a panel or card with only .path icons never loads them).
//
//   import { mdiBabyBottle } from "@mdi/js";
//   html`<wa-icon .path=${mdiBabyBottle} label="Feeding"></wa-icon>`
//
// Without a label the icon is decorative (hidden from screen readers).

import { css, html, LitElement, nothing, svg } from "lit";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";

declare const __KIT_WA_PREFIX__: string;

type SystemIcons = Record<string, Record<string, string>>;
let systemIcons: SystemIcons | undefined;
let loading: Promise<SystemIcons> | undefined;

const importSystemIcons = async (): Promise<SystemIcons> =>
  (await import("@home-assistant/webawesome/dist/components/icon/library.system.js")).icons;

/** Web Awesome's built-in icons (its "system" library: Font Awesome's SVGs), loaded once; when
 * loading fails (offline, a new version's chunk gone), the next call tries again. `load`: for
 * tests. */
export function loadSystemIcons(load = importSystemIcons): Promise<SystemIcons> {
  loading ??= load().then(
    (icons) => (systemIcons = icons),
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

/** A built-in icon's SVG, as Web Awesome's system library picks it (solid unless the variant
 * says otherwise, then regular, then a question mark). */
export function systemIcon(icons: SystemIcons, name: string, variant = "solid"): string {
  return (
    icons[variant]?.[name] ?? icons.regular[name] ?? icons.regular["circle-question"] ?? ""
  );
}

export class KitWaIcon extends LitElement {
  static properties = {
    path: { attribute: false },
    name: { reflect: true },
    variant: {},
    label: {},
  };

  static styles = css`
    :host {
      box-sizing: content-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      vertical-align: -0.125em;
      width: 1.25em;
      height: 1em;
      min-width: 1.25em;
      min-height: 1em;
    }
    :host([auto-width]) {
      width: auto;
      min-width: 0;
    }
    svg {
      width: 1em;
      height: 1em;
      fill: currentColor;
      overflow: visible;
    }
    /* Web Awesome's own icons, as its icon element draws them (their own viewBox) */
    :host([name]) svg {
      width: auto;
    }
  `;

  /** An @mdi/js path (or any 24x24 SVG path). */
  declare path: string | undefined;
  /** A Web Awesome icon name, as its elements use them (check, chevron-down, xmark, ...). */
  declare name: string | undefined;
  declare variant: string | undefined;
  /** What the icon means, for screen readers; without it the icon is decorative. */
  declare label: string | undefined;

  render() {
    if (this.path) {
      return html`<svg
        part="svg"
        viewBox="0 0 24 24"
        role=${this.label ? "img" : "presentation"}
        aria-label=${this.label || nothing}
        aria-hidden=${this.label ? nothing : "true"}
      >
        ${svg`<path d=${this.path}></path>`}
      </svg>`;
    }
    if (!this.name) return nothing;
    if (!systemIcons) {
      // when loading fails the icon stays empty; its next render tries again
      loadSystemIcons().then(
        () => this.requestUpdate(),
        () => undefined,
      );
      return nothing;
    }
    // the package's own SVG text, not data from the page
    return unsafeSVG(systemIcon(systemIcons, this.name, this.variant));
  }

  updated(): void {
    const drawn = this.shadowRoot?.querySelector("svg");
    if (!drawn || this.path) return;
    drawn.setAttribute("part", "svg");
    if (this.label) {
      drawn.setAttribute("role", "img");
      drawn.setAttribute("aria-label", this.label);
      drawn.removeAttribute("aria-hidden");
    } else {
      drawn.setAttribute("role", "presentation");
      drawn.setAttribute("aria-hidden", "true");
      drawn.removeAttribute("aria-label");
    }
  }
}

const tag = `${__KIT_WA_PREFIX__}wa-icon`;
if (!customElements.get(tag)) customElements.define(tag, KitWaIcon);
export default KitWaIcon;
