// Home Assistant's common/feature-detect/support-native-element-internals.ts, which the kit's
// elements use (from ha-integration-kit; do not edit, `mise run kit:update` replaces
// frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/common/feature-detect/support-native-element-internals.ts (Apache-2.0,
// https://github.com/home-assistant/frontend): its own code, with decorators applied as calls, the
// kit's import paths and the integration's element names.

let supported: boolean | undefined;

const detect = (): boolean => {
  if (
    !globalThis.ElementInternals ||
    !globalThis.HTMLElement?.prototype.attachInternals
  ) {
    return false;
  }
  // Native internals keep their WebIDL brand even when `attachInternals` is
  // wrapped (e.g. by `@webcomponents/scoped-custom-element-registry`, which
  // broke the previous `[native code]` source check in the app bundle).
  // `element-internals-polyfill` swaps in a plain class, which has no brand,
  // and must not count as native: login on legacy browsers relies on
  // validation being skipped there (#51338).
  return (
    Object.prototype.toString.call(globalThis.ElementInternals.prototype) ===
    "[object ElementInternals]"
  );
};

/**
 * Indicates whether the current browser has native ElementInternals support.
 * Probed on first use so importing this module has no side effects.
 */
export const supportsNativeElementInternals = (): boolean => {
  supported ??= detect();
  return supported;
};
