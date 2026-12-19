// Tests of the types of Web Awesome's utility stylesheets (from ha-integration-kit; do not edit,
// `mise run kit:update` replaces frontend/test/kit/).
import layout from "@home-assistant/webawesome/dist/styles/utilities/layout.css.js";
import text from "@home-assistant/webawesome/dist/styles/utilities/text.css.js";
import { CSSResult } from "lit";
import { expect, it } from "vitest";

it("imports the layout and text stylesheets as Lit css", () => {
  // what webawesome-styles.d.ts declares: Lit css a component's `static styles` can take
  expect(layout).toBeInstanceOf(CSSResult);
  expect(text).toBeInstanceOf(CSSResult);
  // the classes the Layout and Text pages use, under Web Awesome's own names (never renamed)
  for (const name of ["wa-stack", "wa-cluster", "wa-grid", "wa-split"]) {
    expect(layout.cssText).toContain(name);
  }
  for (const name of [".wa-heading-", ".wa-body-", ".wa-caption-"]) {
    expect(text.cssText).toContain(name);
  }
});
