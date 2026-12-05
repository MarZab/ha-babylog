// Home Assistant's common/dom/get_main_window.ts, which the kit's elements use (from
// ha-integration-kit; do not edit, `mise run kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/common/dom/get_main_window.ts (Apache-2.0, https://github.com/home-assistant/frontend): its
// own code, with decorators applied as calls, the kit's import paths and the integration's element
// names.

import { MAIN_WINDOW_NAME } from "./main_window.js";

export const mainWindow = (() => {
  try {
    return window.name === MAIN_WINDOW_NAME
      ? window
      : parent.name === MAIN_WINDOW_NAME
        ? parent
        : top!;
  } catch {
    return window;
  }
})();
