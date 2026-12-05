// Tests of Web Awesome in panels (from ha-integration-kit; do not edit, `mise run kit:update`
// replaces frontend/test/kit/): the build's renames, the kit's icon element in Web Awesome, and
// the kit's Home Assistant elements next to Web Awesome's own.
import { mdiBabyBottle, mdiCheck } from "@mdi/js";
import "@home-assistant/webawesome/dist/components/button/button.js";
import "@home-assistant/webawesome/dist/components/checkbox/checkbox.js";
import { describe, expect, it } from "vitest";

import { renamer } from "../../../tools/kit/scripts/webawesome.ts";
import { HaButton } from "../../src/kit/ha/button.js";
import "../../src/kit/ha/switch.js";
import { KitWaIcon } from "../../src/kit/wa-icon.js";

const elements = ["button", "dropdown", "dropdown-item", "icon", "select", "spinner"];

describe("the build's renames", () => {
  const { library, source } = renamer(elements, "agenda-", ["button", "dropdown-item"]);

  it("renames every element name in Web Awesome's files", () => {
    expect(library('customElement("wa-dropdown-item"); html`<wa-spinner></wa-spinner>`')).toBe(
      'customElement("agenda-wa-dropdown-item"); html`<agenda-wa-spinner></agenda-wa-spinner>`',
    );
    expect(library('this.closest("wa-select, wa-combobox")')).toBe(
      'this.closest("agenda-wa-select, wa-combobox")', // wa-combobox is not an element here
    );
  });

  it("renames the kit's Home Assistant elements in the panel, and no other ha-* names", () => {
    expect(source("html`<ha-button></ha-button><ha-icon-button></ha-icon-button>`")).toBe(
      "html`<agenda-ha-button></agenda-ha-button><ha-icon-button></ha-icon-button>`",
    );
    expect(source('css`ha-button { margin: 0 }` closest("ha-dropdown-item")')).toBe(
      'css`agenda-ha-button { margin: 0 }` closest("agenda-ha-dropdown-item")',
    );
    expect(library('"ha-button"')).toBe('"ha-button"'); // Web Awesome has no ha-* names
  });

  it("leaves variables, classes and unknown names alone", () => {
    const css = ".wa-stack { color: var(--wa-color-brand-fill-loud) } wa-tooltip-arrow {}";
    expect(library(css)).toBe(css);
  });

  it("renames the panel's elements where they mean an element", () => {
    expect(
      source(
        [
          'html`<wa-button @click=${go}>Save</wa-button><wa-select @wa-select=${pick}></wa-select>`',
          "css`wa-button::part(base) { padding: 0 } .wa-button {}`",
          'this.renderRoot.querySelector("wa-dropdown > wa-dropdown-item")',
          'this.renderRoot.querySelectorAll<HTMLElement>("wa-button")',
          'el.addEventListener("wa-select", pick); const label = "wa-select";',
        ].join("\n"),
      ),
    ).toBe(
      [
        "html`<agenda-wa-button @click=${go}>Save</agenda-wa-button>" +
          "<agenda-wa-select @wa-select=${pick}></agenda-wa-select>`",
        "css`agenda-wa-button::part(base) { padding: 0 } .wa-button {}`",
        'this.renderRoot.querySelector("agenda-wa-dropdown > agenda-wa-dropdown-item")',
        'this.renderRoot.querySelectorAll<HTMLElement>("agenda-wa-button")',
        'el.addEventListener("wa-select", pick); const label = "wa-select";',
      ].join("\n"),
    );
  });
});

describe("the kit's icon in Web Awesome", () => {
  it("is the icon element Web Awesome's elements use", () => {
    expect(customElements.get("wa-icon")).toBe(KitWaIcon);
  });

  it("draws an @mdi/js path", async () => {
    const icon = document.createElement("wa-icon") as unknown as KitWaIcon;
    icon.path = mdiBabyBottle;
    icon.label = "Feeding";
    document.body.append(icon);
    await icon.updateComplete;
    const svg = icon.shadowRoot!.querySelector("svg")!;
    expect(svg.querySelector("path")!.getAttribute("d")).toBe(mdiBabyBottle);
    expect(svg.getAttribute("aria-label")).toBe("Feeding");
    icon.remove();
  });

  it("draws Web Awesome's own icons as MDI", async () => {
    const box = document.createElement("wa-checkbox") as HTMLElement & {
      checked: boolean;
      updateComplete: Promise<boolean>;
    };
    box.checked = true;
    document.body.append(box);
    await box.updateComplete;
    const icon = box.shadowRoot!.querySelector("wa-icon") as unknown as KitWaIcon;
    await icon.updateComplete;
    expect(icon.shadowRoot!.querySelector("path")!.getAttribute("d")).toBe(mdiCheck);
    box.remove();
  });
});

describe("the kit's Home Assistant elements", () => {
  it("are Web Awesome's, with Home Assistant's defaults and styles", async () => {
    const plain = document.createElement("wa-button") as HTMLElement & { variant: string };
    const ha = document.createElement("ha-button") as HaButton;
    expect(ha).toBeInstanceOf(customElements.get("wa-button")!);
    expect(plain.variant).toBe("neutral"); // Web Awesome's own stays as it is
    expect(ha.variant).toBe("brand");
    const css = [HaButton.styles].flat(3).map((s) => String((s as { cssText?: string }).cssText));
    expect(css.join("")).toContain("--ha-button-border-radius");
  });

  it("are registered under Home Assistant's names", () => {
    expect(customElements.get("ha-switch")).toBeDefined();
  });
});
