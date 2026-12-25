// Home Assistant's common/dom/is-swipe-locked.ts, which the kit's elements use (from
// ha-integration-kit; do not edit, `mise run kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.7,
// src/common/dom/is-swipe-locked.ts (Apache-2.0, https://github.com/home-assistant/frontend): its
// own code, with decorators applied as calls, the kit's import paths and the integration's element
// names.

declare const __KIT_WA_PREFIX__: string;

const SWIPE_LOCKED_COMPONENTS = new Set([
  "ha-control-slider",
  `${__KIT_WA_PREFIX__}ha-slider`,
  "ha-control-switch",
  "ha-control-circular-slider",
  "ha-state-control-cover",
  "ha-hs-color-picker",
  "ha-map",
  // Charts pan and pinch-zoom on touch
  "ha-chart-base",
  "ha-more-info-control-select-container",
  "ha-filter-chip",
  // Toasts are inside the sheet while it is open
  "notification-manager",
]);

const SWIPE_LOCKED_CLASSES = new Set([
  "volume-slider-container",
  "forecast",
  // A zoomed in camera picture pans on touch
  "camera-player-zoomed",
]);

/**
 * Whether a touch inside a bottom sheet belongs to its content rather than to
 * the sheet: it started in something scrolled away from its top, or in a
 * control that drags on its own. Only the path up to the sheet is checked.
 */
export const isSwipeLocked = (
  path: EventTarget[],
  sheet: EventTarget
): boolean => {
  for (const target of path) {
    if (target === sheet) {
      return false;
    }
    if (
      target instanceof HTMLElement &&
      (target.scrollTop > 0 ||
        SWIPE_LOCKED_COMPONENTS.has(target.localName) ||
        Array.from(target.classList).some((cls) =>
          SWIPE_LOCKED_CLASSES.has(cls)
        ))
    ) {
      return true;
    }
  }
  return false;
};
