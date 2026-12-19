// Test helpers from ha-integration-kit (do not edit, `mise run kit:update` replaces
// frontend/test/kit/).
//
//   const hass = fakeHass({ "my/get": () => ({ value: 1 }) });
//   const panel = await mount<MyPanel>("my-panel", { hass });
//   expect(hass.calls).toEqual([{ type: "my/get" }]);
//
// Live updates: a subscribe() is in hass.subscribed while it runs; hass.push("my/subscribe",
// data) sends an event to it. A handler of that type may refuse it by throwing.

import type { LitElement } from "lit";

import type { HomeAssistant, WsMessage } from "../../src/kit/types.js";

type Handler = (msg: WsMessage) => unknown;

export interface FakeHass extends HomeAssistant {
  /** Every callWS message, in order. */
  calls: WsMessage[];
  /** Fire a connection event (e.g. "ready") to its listeners, for a reconnect test. */
  emit(event: string): void;
  /** The messages of the subscriptions that run now, in order. */
  subscribed: WsMessage[];
  /** Send an event to the running subscriptions of this type. */
  push(type: string, data: unknown): void;
}

/** A hass whose callWS answers from `handlers` by type; an unknown type rejects as HA does. */
export function fakeHass(
  handlers: Record<string, Handler> = {},
  overrides: Partial<HomeAssistant> = {},
): FakeHass {
  const calls: WsMessage[] = [];
  const listeners: Record<string, Set<() => void>> = {};
  const live: { msg: WsMessage; callback: (data: unknown) => void }[] = [];
  return {
    states: {},
    language: "en",
    config: { time_zone: "UTC" },
    user: { id: "u1", name: "Test", is_admin: true, is_owner: true },
    calls,
    connection: {
      addEventListener(event: string, listener: () => void): void {
        (listeners[event] ??= new Set()).add(listener);
      },
      removeEventListener(event: string, listener: () => void): void {
        listeners[event]?.delete(listener);
      },
      async subscribeMessage<T>(callback: (data: T) => void, msg: WsMessage) {
        await handlers[msg.type]?.(msg); // a handler may refuse it by throwing
        const entry = { msg, callback: callback as (data: unknown) => void };
        live.push(entry);
        return async () => {
          const at = live.indexOf(entry);
          if (at >= 0) live.splice(at, 1);
        };
      },
    },
    get subscribed(): WsMessage[] {
      return live.map((entry) => entry.msg);
    },
    push(type: string, data: unknown): void {
      for (const entry of [...live]) if (entry.msg.type === type) entry.callback(data);
    },
    emit(event: string): void {
      for (const listener of [...(listeners[event] ?? [])]) listener();
    },
    async callWS<T>(msg: WsMessage): Promise<T> {
      calls.push(msg);
      const handler = handlers[msg.type];
      if (!handler) throw { code: "unknown_command", message: `Unknown command ${msg.type}` };
      return (await handler(msg)) as T;
    },
    async callService() {
      return undefined;
    },
    ...overrides,
  };
}

/** Adds the element to the page with these properties and waits for it to render. */
export async function mount<T extends LitElement>(
  tag: string,
  props: Record<string, unknown> = {},
): Promise<T> {
  const el = document.createElement(tag) as T;
  Object.assign(el, props);
  document.body.append(el);
  await el.updateComplete;
  return el;
}

/** Waits for pending promises (a firstHass call) and the element's next render. */
export async function settle(el: LitElement): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
}
