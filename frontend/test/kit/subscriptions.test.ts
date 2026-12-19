// From ha-integration-kit; do not edit (`mise run kit:update` replaces frontend/test/kit/).
import { describe, expect, it } from "vitest";

import { Subscriptions } from "../../src/kit/subscriptions.js";
import { fakeHass } from "./fake-hass.js";

function host(hass: ReturnType<typeof fakeHass>) {
  const errors: unknown[] = [];
  return { hass, isConnected: true, errors, showError: (err: unknown) => errors.push(err) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve));

describe("Subscriptions", () => {
  it("takes a message with its keys in another order as the same one", async () => {
    const hass = fakeHass();
    const subscriptions = new Subscriptions(host(hass));
    subscriptions.add({ type: "kit_test/subscribe", shelf: "a", filter: { x: 1, y: 2 } }, () => {});
    subscriptions.add({ filter: { y: 2, x: 1 }, shelf: "a", type: "kit_test/subscribe" }, () => {});
    await tick();
    expect(hass.subscribed).toHaveLength(1);
    subscriptions.remove({ shelf: "a", type: "kit_test/subscribe", filter: { x: 1, y: 2 } });
    await tick();
    expect(hass.subscribed).toEqual([]);
  });

  it("does not show a refusal that arrives after it was stopped", async () => {
    const hass = fakeHass({
      "kit_test/subscribe": async () => {
        await tick();
        throw new Error("refused late");
      },
    });
    const element = host(hass);
    const subscriptions = new Subscriptions(element);
    subscriptions.add({ type: "kit_test/subscribe" }, () => {});
    subscriptions.remove({ type: "kit_test/subscribe" });
    await tick();
    await tick();
    expect(element.errors).toEqual([]);
  });

  it("clears the error of a refusal once the subscription works", async () => {
    let refuse = true;
    const hass = fakeHass({
      "kit_test/subscribe": () => {
        if (refuse) throw new Error("refused");
      },
    });
    const element = host(hass);
    const subscriptions = new Subscriptions(element);
    subscriptions.add({ type: "kit_test/subscribe" }, () => {});
    await tick();
    expect(element.errors).toHaveLength(1);
    refuse = false;
    subscriptions.connected(); // the element is back on the page
    await tick();
    expect(hass.subscribed).toHaveLength(1);
    expect(element.errors).toEqual([expect.any(Error), null]);
  });
});
