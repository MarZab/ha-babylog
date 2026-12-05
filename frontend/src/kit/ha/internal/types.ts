// In place of Home Assistant's types.ts (frontend 20261125.4) for the kit's copies of its elements:
// the types the copied files use from Home Assistant's src/types.ts. From ha-integration-kit; do
// not edit, `mise run kit:update` replaces frontend/src/kit/.
export type Constructor<T = any> = new (...args: any[]) => T;

/** The part of Home Assistant's HomeAssistant type the copied files use. */
export interface HomeAssistant {
  auth: {
    external?: {
      fireMessage(message: { type: string; payload?: unknown }): void;
      [key: string]: unknown;
    };
  };
  [key: string]: unknown;
}

declare global {
  // Declared by Home Assistant elsewhere (ha-sortable): fired by ha-tab-group
  interface HASSDomEvents {
    "item-moved": { oldIndex: number; newIndex: number };
  }
}
