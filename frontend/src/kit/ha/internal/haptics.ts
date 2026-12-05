// Home Assistant's data/haptics.ts, which the kit's elements use (from ha-integration-kit; do not
// edit, `mise run kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/data/haptics.ts (Apache-2.0, https://github.com/home-assistant/frontend): its own code, with
// decorators applied as calls, the kit's import paths and the integration's element names.

/**
 * Broadcast haptic feedback requests
 */

import type { HASSDomEvent } from "./fire_event.js";
import { fireEvent } from "./fire_event.js";

// Allowed types are from iOS HIG.
// https://developer.apple.com/design/human-interface-guidelines/ios/user-interaction/feedback/#haptics
// Implementors on platforms other than iOS should attempt to match the patterns (shown in HIG) as closely as possible.
export type HapticType =
  | "success"
  | "warning"
  | "failure"
  | "light"
  | "medium"
  | "heavy"
  | "selection";

declare global {
  // for fire event
  interface HASSDomEvents {
    haptic: HapticType;
  }

  interface GlobalEventHandlersEventMap {
    haptic: HASSDomEvent<HASSDomEvents["haptic"]>;
  }
}

export const forwardHaptic = (node: HTMLElement, hapticType: HapticType) => {
  fireEvent(node, "haptic", hapticType);
};
