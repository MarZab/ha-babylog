// Tests of the kit's toast (from ha-integration-kit; do not edit, `mise run kit:update` replaces
// frontend/test/kit/).

import { html } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KitPanel, setModalOpen } from "../../src/kit/index.js";
import { closeToast, KitToast, showToast } from "../../src/kit/toast.js";
import { fakeHass, mount } from "./fake-hass.js";

class KitToastPanel extends KitPanel {
  protected renderContent() {
    return html`<div id="dialog"></div>`;
  }
}
customElements.define("kit-toast-panel", KitToastPanel);

const FRAME = 20;
let panel: KitToastPanel;
const toast = () => panel.shadowRoot!.querySelector<KitToast>("kit-toast")!;
const part = (selector: string) => toast().shadowRoot!.querySelector<HTMLElement>(selector);
const text = () => part(".text")?.textContent?.trim();
/** Puts the pointer on the toast, or takes it away (which happy-dom does not do). */
const pointAt = (on: boolean, event = true) => {
  const el = toast();
  Reflect.deleteProperty(el, "matches");
  const matches = el.matches.bind(el);
  if (on) el.matches = ((selector: string) => selector === ":hover" || matches(selector)) as typeof matches;
  if (event) el.dispatchEvent(new Event(on ? "pointerenter" : "pointerleave"));
};
/** The next frame, and what it renders. */
const frame = async (ms = FRAME) => {
  await vi.advanceTimersByTimeAsync(ms);
  await toast()?.updateComplete;
};

beforeEach(async () => {
  panel = await mount<KitToastPanel>("kit-toast-panel", { hass: fakeHass() });
  vi.useFakeTimers();
});
afterEach(() => {
  if (toast()) pointAt(false, false);
  closeToast();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("the toast", () => {
  it("shows a text in a live region that was there before it, then goes", async () => {
    panel.showToast({ text: "Saved" });
    await toast().updateComplete;
    expect(part("[role=status]")?.textContent).toBe("");
    await frame();
    expect(part("[role=status]")?.textContent).toBe("Saved");
    await frame(5000);
    expect(text()).toBe("Saved");
    await frame(1100);
    expect(text()).toBe("");
  });

  it("is an alert, and stays longer, for an error", async () => {
    panel.showToast({ text: "Not saved", error: true });
    await frame();
    expect(part("[role=alert]")?.textContent).toBe("Not saved");
    await frame(9000);
    expect(text()).toBe("Not saved");
  });

  it("runs its action once, and closes", async () => {
    const run = vi.fn();
    panel.showToast({ text: "Deleted", action: { label: "Undo", run } });
    await frame();
    expect(part("button.close")).toBeNull();
    part("button.action")!.click();
    await frame();
    expect(run).toHaveBeenCalledTimes(1);
    expect(text()).toBe("");
  });

  it("shows why its action failed", async () => {
    const run = () => Promise.reject({ code: "gone", message: "It is gone" });
    panel.showToast({ text: "Deleted", action: { label: "Undo", run } });
    await frame();
    part("button.action")!.click();
    await frame();
    await frame();
    expect(part("[role=alert]")?.textContent).toBe("It is gone");
  });

  it("shows why its action failed, also when the action removed the dialog it was in", async () => {
    const dialog = panel.shadowRoot!.querySelector<HTMLElement>("#dialog")!;
    setModalOpen(dialog, true);
    const run = () => {
      dialog.remove();
      setModalOpen(dialog, false);
      throw new Error("It is gone");
    };
    panel.showToast({ text: "Deleted", action: { label: "Undo", run } });
    await frame();
    part("button.action")!.click();
    await frame();
    await frame();
    expect(part("[role=alert]")?.textContent).toBe("It is gone");
  });

  it("replaces the one before it, with a time of its own", async () => {
    panel.showToast({ text: "One" });
    await frame(5000);
    panel.showToast({ text: "Two" });
    await frame(5000);
    expect(text()).toBe("Two");
    expect(panel.shadowRoot!.querySelectorAll("kit-toast")).toHaveLength(1);
  });

  it("shows only the last of two in one frame, and none that was closed", async () => {
    panel.showToast({ text: "One" });
    panel.showToast({ text: "Two" });
    await frame();
    expect(text()).toBe("Two");
    panel.showToast({ text: "Three" });
    closeToast();
    await frame();
    expect(text()).toBe("");
  });

  it("waits while it is pointed at or focused", async () => {
    panel.showToast({ text: "Read me" });
    await frame();
    pointAt(true);
    await frame(60_000);
    expect(text()).toBe("Read me");
    panel.showToast({ text: "Read me too" }); // in its place, under the same pointer
    await frame(60_000);
    expect(text()).toBe("Read me too");
    pointAt(false);
    toast().dispatchEvent(new Event("pointerleave"));
    await frame(6100);
    expect(text()).toBe("");
  });

  it("closes with its button, named in the user's language", async () => {
    panel.hass = { ...fakeHass(), localize: (key) => (key === "ui.common.close" ? "Zapri" : "") };
    panel.showToast({ text: "Saved" });
    await frame();
    expect(part("button.close")?.getAttribute("aria-label")).toBe("Zapri");
    part("button.close")!.click();
    await frame();
    expect(text()).toBe("");
  });

  it("is inside the topmost open dialog, and back when it closes", async () => {
    const dialog = panel.shadowRoot!.querySelector<HTMLElement>("#dialog")!;
    const run = vi.fn();
    panel.showToast({ text: "Deleted", action: { label: "Undo", run } });
    await frame();
    const shown = toast();
    setModalOpen(dialog, true);
    await frame();
    expect(shown.parentNode).toBe(dialog);
    expect(text()).toBe("Deleted"); // moving it does not close it
    setModalOpen(dialog, false);
    await frame();
    expect(shown.parentNode).toBe(panel.shadowRoot);
    expect(text()).toBe("Deleted");
  });

  it("outlives a dialog that is removed in the same step", async () => {
    const dialog = panel.shadowRoot!.querySelector<HTMLElement>("#dialog")!;
    setModalOpen(dialog, true);
    panel.showToast({ text: "Deleted" });
    dialog.remove(); // the panel no longer renders it, still open
    await frame();
    await frame();
    expect(toast().parentNode).toBe(panel.shadowRoot);
    expect(text()).toBe("Deleted");
    await frame(6100); // for its usual time
    expect(text()).toBe("");
    setModalOpen(dialog, false);
  });

  it("outlives a dialog that is removed while it is shown", async () => {
    const dialog = panel.shadowRoot!.querySelector<HTMLElement>("#dialog")!;
    setModalOpen(dialog, true);
    panel.showToast({ text: "Deleted" });
    await frame();
    expect(toast().parentNode).toBe(dialog);
    dialog.remove();
    setModalOpen(dialog, false);
    await frame();
    expect(toast().parentNode).toBe(panel.shadowRoot);
    expect(text()).toBe("Deleted");
  });

  it("does not wait for a pointer that was on it in a removed dialog", async () => {
    const dialog = panel.shadowRoot!.querySelector<HTMLElement>("#dialog")!;
    setModalOpen(dialog, true);
    panel.showToast({ text: "Deleted" });
    await frame();
    pointAt(true);
    pointAt(false, false); // it is no longer under the pointer, and no event says so
    dialog.remove();
    setModalOpen(dialog, false);
    await frame();
    await frame(6100);
    expect(text()).toBe("");
  });

  it("does not come back with a dialog's end once it was closed", async () => {
    const dialog = panel.shadowRoot!.querySelector<HTMLElement>("#dialog")!;
    setModalOpen(dialog, true);
    panel.showToast({ text: "Deleted" });
    await frame();
    closeToast();
    dialog.remove();
    setModalOpen(dialog, false);
    await frame();
    expect(panel.shadowRoot!.querySelector("kit-toast")).toBeNull();
  });

  it("goes to the dialog below one that was removed while it was open", async () => {
    const dialog = panel.shadowRoot!.querySelector<HTMLElement>("#dialog")!;
    const drawer = dialog.parentNode!.appendChild(document.createElement("div"));
    setModalOpen(dialog, true);
    setModalOpen(drawer, true);
    panel.showToast({ text: "Deleted" });
    await frame();
    expect(toast().parentNode).toBe(drawer);
    drawer.remove();
    await frame();
    expect(toast().parentNode).toBe(dialog);
    setModalOpen(dialog, false);
  });

  it("is over the panel, and in the middle of the window in a dialog", async () => {
    const width = document.documentElement.clientWidth;
    panel.getBoundingClientRect = () => ({ left: 256, right: width - 10 }) as DOMRect;
    const sides = () => ["--_left", "--_right"].map((name) => toast().style.getPropertyValue(name));
    const dialog = panel.shadowRoot!.querySelector<HTMLElement>("#dialog")!;
    showToast(dialog, { text: "Deleted" }); // the panel's place, not that of the element in it
    await frame();
    expect(sides()).toEqual(["256px", "10px"]);
    panel.showToast({ text: "Deleted" });
    await frame();
    expect(sides()).toEqual(["256px", "10px"]);
    setModalOpen(dialog, true);
    await frame();
    expect(sides()).toEqual(["0px", "0px"]);
    setModalOpen(dialog, false);
    await frame();
    expect(sides()).toEqual(["256px", "10px"]);
  });

  it("is a popover, shown again above what opens after it", async () => {
    const calls: string[] = [];
    KitToast.prototype.showPopover = () => void calls.push("show");
    KitToast.prototype.hidePopover = () => void calls.push("hide");
    try {
      panel.showToast({ text: "Deleted" });
      await frame();
      expect(toast().popover).toBe("manual");
      expect(calls.at(-1)).toBe("show");
      const dialog = panel.shadowRoot!.querySelector<HTMLElement>("#dialog")!;
      calls.length = 0;
      setModalOpen(dialog, true);
      await frame();
      expect(calls.slice(0, 2)).toEqual(["hide", "show"]);
      expect(calls.at(-1)).toBe("show");
      setModalOpen(dialog, false);
      await frame();
      closeToast();
      expect(calls.at(-1)).toBe("hide");
    } finally {
      Reflect.deleteProperty(KitToast.prototype, "showPopover");
      Reflect.deleteProperty(KitToast.prototype, "hidePopover");
    }
  });

  it("is shown again when its panel is moved on the page", async () => {
    panel.showToast({ text: "Deleted" });
    await frame();
    const show = vi.fn();
    toast().showPopover = show;
    document.body.append(document.createElement("div"));
    document.body.lastElementChild!.append(panel);
    await frame();
    expect(show).toHaveBeenCalled();
    expect(text()).toBe("Deleted");
    Reflect.deleteProperty(toast(), "showPopover");
  });

  it("stays while its button is focused, then its whole time", async () => {
    panel.showToast({ text: "Deleted", action: { label: "Undo", run: () => {} } });
    await frame();
    part("button.action")!.focus();
    await frame(20000);
    expect(text()).toBe("Deleted");
    part("button.action")!.blur();
    await frame(5000);
    expect(text()).toBe("Deleted");
    await frame(1100);
    expect(text()).toBe("");
  });

  it("belongs to the panel, also when an element in a dialog shows it", async () => {
    const dialog = panel.shadowRoot!.querySelector<HTMLElement>("#dialog")!;
    const row = dialog.appendChild(document.createElement("div"));
    setModalOpen(dialog, true);
    showToast(row, { text: "Deleted" });
    await frame();
    expect(toast().parentNode).toBe(dialog);
    row.remove();
    setModalOpen(dialog, false);
    await frame();
    expect(toast().parentNode).toBe(panel.shadowRoot);
    expect(text()).toBe("Deleted");
  });

  it("shows a late failure after the newer toast, not in its place", async () => {
    let fail!: (err: Error) => void;
    const run = () => new Promise<void>((_resolve, reject) => (fail = reject));
    panel.showToast({ text: "Deleted A", action: { label: "Undo", run }, closeLabel: "Zapri" });
    await frame();
    part("button.action")!.click();
    panel.showToast({ text: "Deleted B", action: { label: "Undo", run: () => {} } });
    await frame();
    fail(new Error("A is gone"));
    await frame();
    expect(text()).toBe("Deleted B");
    await frame(6000);
    await frame();
    expect(part("[role=alert]")?.textContent).toBe("A is gone");
    expect(part("button.close")?.getAttribute("aria-label")).toBe("Zapri");
    closeToast();
    await frame(100);
    expect(text()).toBe("");
  });

  it("has its whole time again once the pointer leaves", async () => {
    panel.showToast({ text: "Read me" });
    await frame();
    pointAt(true);
    await frame(5000);
    pointAt(false);
    await frame(5000);
    expect(text()).toBe("Read me");
    await frame(1100);
    expect(text()).toBe("");
  });

  it("does not wait on a touch screen, where what was tapped stays :hover", async () => {
    const media = vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList);
    panel.showToast({ text: "Read me" });
    await frame();
    pointAt(true);
    await frame(6100);
    expect(text()).toBe("");
    expect(media).toHaveBeenCalledWith("(hover: hover)");
    media.mockRestore();
  });

  it.each(["closeToast()", "its panel"])("drops a waiting failure with %s", async (end) => {
    let fail!: (err: Error) => void;
    const run = () => new Promise<void>((_resolve, reject) => (fail = reject));
    panel.showToast({ text: "Deleted A", action: { label: "Undo", run } });
    await frame();
    part("button.action")!.click();
    panel.showToast({ text: "Deleted B" });
    await frame();
    fail(new Error("A is gone"));
    await frame();
    if (end === "closeToast()") closeToast();
    else {
      panel.remove();
      await frame();
      document.body.append(panel);
    }
    await frame();
    expect(text() ?? "").toBe("");
    panel.showToast({ text: "Deleted C" });
    await frame(6100);
    await frame();
    expect(text()).toBe(""); // nor after the next one
  });

  it("goes with its panel", async () => {
    panel.showToast({ text: "Deleted" });
    await frame();
    const shown = toast();
    panel.remove();
    await vi.advanceTimersByTimeAsync(FRAME);
    expect(shown.toast).toBeUndefined();
  });
});
