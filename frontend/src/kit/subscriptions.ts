// Live updates for a panel or a card (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/). KitPanel and KitCard have it as subscribe():
//
//   protected firstHass() {
//     this.subscribe<{ jars: Jar[] }>({ type: "pantry/subscribe" }, (data) => (this.jars = data.jars));
//   }
//
// The subscription lives as long as the element is on the page: it stops when the element is
// removed and starts again when it comes back. After a dropped connection Home Assistant
// subscribes again by itself. Asking twice for the same message (firstHass() runs again in
// reconnected()) keeps the one subscription and takes the newer callback.

import type { HomeAssistant, WsMessage } from "./types.js";

interface Host {
  hass?: HomeAssistant;
  isConnected: boolean;
  showError(err: unknown): void;
}

interface Wanted {
  msg: WsMessage;
  onData: (data: never) => void;
}

/** The same text for the same message, whatever the order of its keys. */
function keyOf(msg: WsMessage): string {
  return JSON.stringify(msg, (_name, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  );
}

export class Subscriptions {
  private readonly _wanted = new Map<string, Wanted>();
  private readonly _live = new Map<string, Promise<() => unknown>>();
  private readonly _failed = new Set<string>();

  constructor(private readonly _host: Host) {}

  /** Subscribe to `msg` (a @subscription command): `onData` gets each event's data. */
  add<T>(msg: WsMessage, onData: (data: T) => void): void {
    const key = keyOf(msg);
    this._wanted.set(key, { msg, onData: onData as (data: never) => void });
    this._start(key);
  }

  /** Stop the subscription to `msg`. */
  remove(msg: WsMessage): void {
    const key = keyOf(msg);
    this._wanted.delete(key);
    this._failed.delete(key);
    this._stop(key);
  }

  /** The element is on the page (again): start what is wanted and not running. */
  connected(): void {
    for (const key of this._wanted.keys()) this._start(key);
  }

  /** The element left the page: stop everything, and keep what is wanted for its return. */
  disconnected(): void {
    for (const key of [...this._live.keys()]) this._stop(key);
  }

  private _start(key: string): void {
    const wanted = this._wanted.get(key);
    const connection = this._host.hass?.connection;
    if (!wanted || this._live.has(key) || !this._host.isConnected || !connection) return;
    const live = connection.subscribeMessage<never>(
      (data) => this._wanted.get(key)?.onData(data),
      wanted.msg,
    );
    this._live.set(key, live);
    live.then(
      () => {
        // it works again after a refusal: the error shown for it goes
        if (this._live.get(key) === live && this._failed.delete(key)) this._host.showError(null);
      },
      (err: unknown) => {
        // refused or unknown: shown, and tried again when the element comes back; not shown
        // when it was stopped meanwhile (unsubscribe(), or the element left the page)
        if (this._live.get(key) !== live) return;
        this._live.delete(key);
        this._failed.add(key);
        this._host.showError(err);
      },
    );
  }

  private _stop(key: string): void {
    const live = this._live.get(key);
    this._live.delete(key);
    live?.then((unsubscribe) => unsubscribe()).catch(() => undefined);
  }
}
