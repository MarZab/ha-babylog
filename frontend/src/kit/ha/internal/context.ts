// In place of Home Assistant's data/context/index.ts (frontend 20261125.4) for the kit's copies of
// its elements: the contexts the copied files consume, under Home Assistant's keys: on Home
// Assistant's page its own providers answer them. From ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/.
import { createContext } from "@lit/context";

import type { HomeAssistant } from "./types.js";

/** The part of Home Assistant's HomeAssistantInternationalization the copied files use. */
export interface HomeAssistantInternationalization {
  localize: (key: string, ...args: any[]) => string;
  language: string;
  [key: string]: unknown;
}

/** The part of Home Assistant's HomeAssistantConfig the copied files use. */
export interface HomeAssistantConfig {
  auth: HomeAssistant["auth"];
  [key: string]: unknown;
}

export const internationalizationContext =
  createContext<HomeAssistantInternationalization>("hassInternationalization");

export const configContext = createContext<HomeAssistantConfig>("hassConfig");
