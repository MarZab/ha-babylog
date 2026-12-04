// The kit's element names (from ha-integration-kit; do not edit, `mise run kit:update` replaces
// frontend/src/kit/). Custom element names are global to the page and every integration bundles
// its own copy of the kit, so each registers its elements under its own domain: pantry's are
// pantry-kit-button, pantry-kit-select, ... (vite.config.ts sets __KIT_DOMAIN__ when it builds);
// in tests they are kit-button, kit-select, ... Panels use them through ui.ts and never write
// the names; style them by class.

declare const __KIT_DOMAIN__: string | undefined;

const domain = typeof __KIT_DOMAIN__ === "string" ? __KIT_DOMAIN__ : "";

/** "pantry-kit" in pantry's build, "kit" in tests. */
export const KIT_PREFIX = domain ? `${domain}-kit` : "kit";

/** The registered name of a kit element: tagName("button") is "pantry-kit-button" in pantry. */
export const tagName = (name: string): string => `${KIT_PREFIX}-${name}`;

/** Registers a kit element under this integration's name (once). */
export function defineKit(name: string, element: CustomElementConstructor): string {
  const tag = tagName(name);
  if (!customElements.get(tag)) customElements.define(tag, element);
  return tag;
}
