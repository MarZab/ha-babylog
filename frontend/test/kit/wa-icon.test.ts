// Tests of the kit's icon element (from ha-integration-kit; do not edit, `mise run kit:update`
// replaces frontend/test/kit/): Web Awesome's own icons when loading them fails once. A file of
// its own: the icons are loaded once per page, and this needs a page that has not loaded them.
import { describe, expect, it } from "vitest";

import { type KitWaIcon, loadSystemIcons } from "../../src/kit/wa-icon.js";

describe("Web Awesome's own icons", () => {
  it("are loaded again by a later render when loading them failed", async () => {
    // a load that fails (offline, a new version's chunk gone), while an icon is drawn
    const failed = loadSystemIcons(
      () => new Promise((_, reject) => setTimeout(() => reject(new Error("offline")), 10)),
    );
    const icon = document.createElement("wa-icon") as unknown as KitWaIcon;
    icon.name = "check";
    document.body.append(icon);
    await icon.updateComplete;
    await expect(failed).rejects.toThrow("offline");
    expect(icon.shadowRoot!.querySelector("svg")).toBeNull();

    icon.requestUpdate(); // the next render loads them again
    await icon.updateComplete;
    const icons = await loadSystemIcons();
    await icon.updateComplete;
    expect(icons.solid.check).toContain("<svg");
    expect(icon.shadowRoot!.querySelector("svg")).not.toBeNull();
    icon.remove();
  });
});
