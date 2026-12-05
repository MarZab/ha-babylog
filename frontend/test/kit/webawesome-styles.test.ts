// Tests of the types of Web Awesome's utility stylesheets (from ha-integration-kit; do not edit,
// `mise run kit:update` replaces frontend/test/kit/).
import layout from "@home-assistant/webawesome/dist/styles/utilities/layout.css.js";
import text from "@home-assistant/webawesome/dist/styles/utilities/text.css.js";
import type { CSSResult } from "lit";
import { expect, it } from "vitest";

it("imports the layout and text stylesheets as Lit css", () => {
  const sheets: CSSResult[] = [layout, text];
  expect(sheets.map((sheet) => sheet.cssText.includes("wa-"))).toEqual([true, true]);
});
