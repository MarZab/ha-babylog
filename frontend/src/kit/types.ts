// What a panel uses of Home Assistant's frontend objects (from ha-integration-kit; do not
// edit, `mise run kit:update` replaces frontend/src/kit/). Only the parts our panels need:
// add here, in the template, when a panel needs more.

export interface HassEntity {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
}

export interface HassUser {
  id: string;
  name: string;
  is_admin: boolean;
  is_owner: boolean;
}

export interface WsMessage {
  type: string;
  [key: string]: unknown;
}

/** An entity registry entry, as the frontend has it (hass.entities). */
export interface HassEntityEntry {
  entity_id: string;
  device_id?: string | null;
}

export interface HomeAssistant {
  states: Record<string, HassEntity>;
  entities?: Record<string, HassEntityEntry>;
  user?: HassUser;
  /** Home Assistant's own texts, by key. */
  localize?: (key: string) => string;
  language: string;
  /** The user's profile: time_zone "server" (Home Assistant's) or "local" (the browser's). */
  locale?: {
    language: string;
    time_zone?: "local" | "server" | string;
    /** 12 or 24 hours: "language" (its usual), "system" (the browser's), "12", "24". */
    time_format?: "language" | "system" | "12" | "24" | string;
    /** The week's first day: "language" (its usual) or a day ("monday", "sunday", ...). */
    first_weekday?: string;
    /** Numeric dates: "language", "system", "DMY", "MDY" or "YMD". */
    date_format?: string;
  };
  config: { time_zone: string; [key: string]: unknown };
  themes?: { darkMode?: boolean; [key: string]: unknown };
  /** The live websocket connection. "ready" fires on the first connect and on every reconnect. */
  connection?: {
    addEventListener(event: string, listener: () => void): void;
    removeEventListener(event: string, listener: () => void): void;
    /** A @subscription command: `callback` gets each event; the promise gives how to stop.
     * Home Assistant subscribes again by itself after a reconnect. */
    subscribeMessage<T>(
      callback: (data: T) => void,
      msg: WsMessage,
      options?: { resubscribe?: boolean },
    ): Promise<() => Promise<void>>;
  };
  /** fetch() as the logged-in user, for what WebSocket cannot carry. */
  fetchWithAuth?(path: string, init?: RequestInit): Promise<Response>;
  callWS<T = unknown>(msg: WsMessage): Promise<T>;
  callService(domain: string, service: string, data?: Record<string, unknown>): Promise<unknown>;
}

/** The panel's registration (_kit/panel.py): its title, URL path and config. */
export interface PanelInfo {
  component_name: string;
  url_path: string;
  title: string | null;
  icon: string | null;
  config: { version?: string; [key: string]: unknown };
}
