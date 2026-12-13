// Test helpers from ha-integration-kit (do not edit, `mise run kit:update` replaces
// frontend/test/kit/).
//
//   const hass = fakeHass({ "my/get": () => ({ value: 1 }) });
//   const panel = await mount<MyPanel>("my-panel", { hass });
//   expect(hass.calls).toEqual([{ type: "my/get" }]);

import type { LitElement } from "lit";

import type { HomeAssistant, WsMessage } from "../../src/kit/types.js";

type Handler = (msg: WsMessage) => unknown;

export interface FakeHass extends HomeAssistant {
  /** Every callWS message, in order. */
  calls: WsMessage[];
  /** Fire a connection event (e.g. "ready") to its listeners, for a reconnect test. */
  emit(event: string): void;
}

/** A hass whose callWS answers from `handlers` by type; an unknown type rejects as HA does. */
export function fakeHass(
  handlers: Record<string, Handler> = {},
  overrides: Partial<HomeAssistant> = {},
): FakeHass {
  const calls: WsMessage[] = [];
  const listeners: Record<string, Set<() => void>> = {};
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
