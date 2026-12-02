// Tests of the kit's translator (do not edit, `mise run kit:update` replaces this folder).

import { describe, expect, it } from "vitest";

import { translator } from "../../src/kit/i18n.js";

const TEXTS = {
  en: { hello: "Hello {name}", only_en: "English", clicks_one: "{count} click", clicks_other: "{count} clicks" },
  sl: {
    hello: "Živjo {name}",
    clicks_one: "{count} klik",
    clicks_two: "{count} klika",
    clicks_few: "{count} kliki",
    clicks_other: "{count} klikov",
  },
};

describe("translator", () => {
  it("picks the language, fills in values and falls back to English", () => {
    const t = translator(TEXTS, "sl-SI");
    expect(t("hello", { name: "Ana" })).toBe("Živjo Ana");
    expect(t("only_en")).toBe("English");
    expect(translator(TEXTS, "de")("hello", { name: "Max" })).toBe("Hello Max");
    expect(t("hello")).toBe("Živjo {name}"); // a missing value stays visible
  });

  it("uses the language's plural forms", () => {
    const sl = translator(TEXTS, "sl");
    expect([1, 2, 3, 5, 101].map((count) => sl("clicks", { count }))).toEqual([
      "1 klik",
      "2 klika",
      "3 kliki",
      "5 klikov",
      "101 klik",
    ]);
    expect(translator(TEXTS, "en")("clicks", { count: 2 })).toBe("2 clicks");
  });

  it("checks keys against English", () => {
    const t = translator(TEXTS, "en");
    // @ts-expect-error: not an English key
    expect(t("helo")).toBe("helo");
    // @ts-expect-error: another language may not add keys English does not have
    translator({ en: { a: "A" }, sl: { b: "B" } }, "sl");
  });
});
