// Home Assistant's util/is_ios.ts, which the kit's elements use (from ha-integration-kit; do not
// edit, `mise run kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/util/is_ios.ts (Apache-2.0, https://github.com/home-assistant/frontend): its own code, with
// decorators applied as calls, the kit's import paths and the integration's element names.

import type { HomeAssistant } from "./types.js";
import { isSafari } from "./is_safari.js";

export const isIosApp = (
  authExternal: HomeAssistant["auth"]["external"]
): boolean => !!authExternal && isSafari;

export const isIosDevice = (): boolean =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (/macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
