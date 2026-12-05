// Home Assistant's common/dom/stop_propagation.ts, which the kit's elements use (from
// ha-integration-kit; do not edit, `mise run kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/common/dom/stop_propagation.ts (Apache-2.0, https://github.com/home-assistant/frontend): its
// own code, with decorators applied as calls, the kit's import paths and the integration's element
// names.

// @ts-nocheck: a parameter without a type
export const stopPropagation = (ev) => ev.stopPropagation();

export const stopKeydownEnterSpacePropagation = (ev: KeyboardEvent) => {
  if (ev.key === "Enter" || ev.key === " " || ev.key === "Spacebar") {
    ev.stopPropagation();
  }
};
