// Tests of Web Awesome in panels (from ha-integration-kit; do not edit, `mise run kit:update`
// replaces frontend/test/kit/): the build's renames and the kit's icon element in Web Awesome.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { mdiBabyBottle } from "@mdi/js";
import "@home-assistant/webawesome/dist/components/checkbox/checkbox.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  IDEMPOTENT_DEFINE,
  inside,
  integrationDomain,
  leftoverNames,
  renamer,
  webAwesomeNames,
} from "../../../tools/kit/scripts/webawesome.ts";
import { KitWaIcon, loadSystemIcons, systemIcon } from "../../src/kit/wa-icon.js";

const elements = [
  "button",
  "dialog",
  "dropdown",
  "dropdown-item",
  "icon",
  "option",
  "select",
  "spinner",
];

describe("the build's renames", () => {
  const { library, source } = renamer(elements, "pantry-", ["button", "dropdown-item"]);

  it("renames every element name in Web Awesome's files", () => {
    expect(library('customElement("wa-dropdown-item"); html`<wa-spinner></wa-spinner>`')).toBe(
      'customElement("pantry-wa-dropdown-item"); html`<pantry-wa-spinner></pantry-wa-spinner>`',
    );
    expect(library('this.closest("wa-select, wa-combobox")')).toBe(
      'this.closest("pantry-wa-select, wa-combobox")', // wa-combobox is not an element here
    );
  });

  it("renames the kit's Home Assistant elements in the panel, and no other ha-* names", () => {
    expect(source("html`<ha-button></ha-button><ha-icon-button></ha-icon-button>`")).toBe(
      "html`<pantry-ha-button></pantry-ha-button><ha-icon-button></ha-icon-button>`",
    );
    expect(source('css`ha-button { margin: 0 }` closest("ha-dropdown-item")')).toBe(
      'css`pantry-ha-button { margin: 0 }` closest("pantry-ha-dropdown-item")',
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
        "html`<pantry-wa-button @click=${go}>Save</pantry-wa-button>" +
          "<pantry-wa-select @wa-select=${pick}></pantry-wa-select>`",
        "css`pantry-wa-button::part(base) { padding: 0 } .wa-button {}`",
        'this.renderRoot.querySelector("pantry-wa-dropdown > pantry-wa-dropdown-item")',
        'this.renderRoot.querySelectorAll<HTMLElement>("pantry-wa-button")',
        'el.addEventListener("wa-select", pick); const label = "wa-select";',
      ].join("\n"),
    );
  });

  it("leaves part names in ::part() alone, also those that are element names too", () => {
    expect(source("css`ha-button::part(wa-button):hover, ::part( base wa-dialog ) {} wa-icon {}`")).toBe(
      "css`pantry-ha-button::part(wa-button):hover, ::part( base wa-dialog ) {} pantry-wa-icon {}`",
    );
  });

  it("keeps the names of the parts the kit's elements export", () => {
    const root = resolve(import.meta.dirname, "../../..");
    const dir = resolve(root, "frontend/src/kit/ha");
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    const build = renamer(webAwesomeNames(root).elements, "pantry-", files.map((f) => f.slice(0, -3)));
    const parts = new Set<string>();
    for (const f of files) {
      const built = build.source(readFileSync(resolve(dir, f), "utf8"));
      for (const m of built.matchAll(/exportparts="([^"]*)"/g)) {
        for (const pair of m[1].split(",")) parts.add(pair.split(":").at(-1)!.trim());
      }
    }
    expect(parts).toContain("wa-input"); // a part and an element
    for (const part of parts) {
      const css = `css\`.a::part(${part}) {}\``;
      expect(build.source(css), part).toBe(css);
    }
  });

  it("renames lookups whose selector has quotes or ${...} parts", () => {
    expect(source(`el.querySelector('wa-option[value="a"]')`)).toBe(
      `el.querySelector('pantry-wa-option[value="a"]')`,
    );
    expect(source('el.querySelector(`wa-option[value="${v}"] + wa-button`)')).toBe(
      'el.querySelector(`pantry-wa-option[value="${v}"] + pantry-wa-button`)',
    );
    expect(source(`el.closest("wa-dialog:not([open='x'])")`)).toBe(
      `el.closest("pantry-wa-dialog:not([open='x'])")`,
    );
  });

  it("renames css blocks with css blocks inside", () => {
    expect(source("css`a {} ${narrow ? css`wa-button {}` : css``} wa-dialog {}`")).toBe(
      "css`a {} ${narrow ? css`pantry-wa-button {}` : css``} pantry-wa-dialog {}`",
    );
    expect(source("css`wa-button { ${unsafeCSS(\"wa-dialog\")} } ha-button {}`")).toBe(
      "css`pantry-wa-button { ${unsafeCSS(\"wa-dialog\")} } pantry-ha-button {}`",
    );
  });

  it("reads past regular expressions with quotes in them", () => {
    expect(source("const q = /[\"'`]/g;\nel.querySelector(\"wa-button\");")).toBe(
      "const q = /[\"'`]/g;\nel.querySelector(\"pantry-wa-button\");",
    );
  });

  it("leaves a name right after ${__KIT_WA_PREFIX__} alone", () => {
    expect(source("customElements.get(`${__KIT_WA_PREFIX__}ha-button`)")).toBe(
      "customElements.get(`${__KIT_WA_PREFIX__}ha-button`)",
    );
    expect(source("css`${x}wa-button {}`")).toBe("css`${x}wa-button {}`");
  });

  it("gives the kit's own elements one prefix: their lookups match their names", () => {
    // the build's renames, then its define of __KIT_WA_PREFIX__
    const root = resolve(import.meta.dirname, "../../..");
    const dir = resolve(root, "frontend/src/kit/ha");
    const ha = readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => f.slice(0, -3));
    const build = renamer(webAwesomeNames(root).elements, "pantry-", ha);
    let count = 0;
    for (const name of ha) {
      const built = build
        .source(readFileSync(resolve(dir, `${name}.ts`), "utf8"))
        .replaceAll("${__KIT_WA_PREFIX__}", "pantry-");
      expect(built, name).not.toContain("pantry-pantry-");
      const get = [...built.matchAll(/customElements\.get\(`([^`]*)`\)/g)].map((m) => m[1]);
      const define = [...built.matchAll(/customElements\.define\(`([^`]*)`/g)].map((m) => m[1]);
      expect(get, name).toEqual([`pantry-ha-${name}`]);
      expect(define, name).toEqual(get);
      count++;
    }
    expect(count).toBeGreaterThan(15);
  });
});

describe("the integration's domain", () => {
  const component = (...domains: string[]) => {
    const root = mkdtempSync(resolve(tmpdir(), "kit-domain-"));
    for (const domain of domains) {
      const dir = resolve(root, "custom_components", domain);
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, "manifest.json"), JSON.stringify({ domain }));
    }
    mkdirSync(resolve(root, "custom_components/__pycache__"), { recursive: true });
    return root;
  };

  // mise sets DOMAIN for the tests too
  beforeEach(() => void vi.stubEnv("DOMAIN", undefined));
  afterEach(() => void vi.unstubAllEnvs());

  it("is DOMAIN when it is set", () => {
    vi.stubEnv("DOMAIN", "larder");
    expect(integrationDomain(component("pantry"))).toBe("larder");
  });

  it("is the only integration in custom_components without it", () => {
    expect(integrationDomain(component("pantry"))).toBe("pantry");
  });

  it("is asked for when there is none, or more than one", () => {
    expect(() => integrationDomain(component())).toThrow("DOMAIN");
    expect(() => integrationDomain(component("larder", "pantry"))).toThrow("DOMAIN");
  });
});

describe("the build's last check", () => {
  const left = (code: string) =>
    leftoverNames(code, elements, ["button"], ["wa-select", "wa-show"]).sort();

  it("finds element names left plain", () => {
    expect(left('customElements.define("wa-button",X)')).toEqual(["wa-button"]);
    expect(left('document.createElement("wa-select")')).toEqual(["wa-select"]);
    expect(left('e.querySelector("pantry-wa-dropdown > wa-select")')).toEqual(["wa-select"]);
    expect(left("html`<wa-dialog open></wa-dialog>`")).toEqual(["wa-dialog", "wa-dialog"]);
    expect(left('"<ha-button>"')).toEqual(["ha-button"]);
  });

  it("leaves event names, renamed names and other ha-* names", () => {
    const code = [
      'class S extends Event{constructor(e){super("wa-select",{bubbles:!0})}}',
      'el.addEventListener("wa-select",f);const label="wa-select";',
      "html`<pantry-wa-select @wa-select=${f}></pantry-wa-select><ha-card></ha-card>`",
      'e.querySelector("pantry-wa-dropdown > pantry-wa-select, .wa-button")',
      'x.dispatchEvent(new CustomEvent("wa-show"))',
    ].join("\n");
    expect(left(code)).toEqual([]);
  });
});

describe("the build's idempotent registration", () => {
  // A registry that throws on a duplicate define, as the browser's does.
  class FakeRegistry {
    private readonly map = new Map<string, unknown>();
    get(name: string): unknown {
      return this.map.get(name);
    }
    define(name: string, ctor: unknown): void {
      if (this.map.has(name)) throw new Error(`"${name}" has already been used with this registry`);
      this.map.set(name, ctor);
    }
  }
  // Run the intro against a registry of our own: the shim reads globalThis.customElements, and a
  // `globalThis` parameter shadows the real global inside the Function, so nothing global changes.
  const install = (r: FakeRegistry): void => {
    new Function("globalThis", IDEMPOTENT_DEFINE)({ customElements: r });
  };

  it("makes a second define of a renamed tag a no-op, installed once by any number of chunks", () => {
    const r = new FakeRegistry();
    install(r);
    install(r); // a second chunk's intro: a no-op (the marker is already set)
    const First = class {};
    r.define("pantry-wa-spinner", First);
    expect(() => r.define("pantry-wa-spinner", class {})).not.toThrow();
    expect(r.get("pantry-wa-spinner")).toBe(First);
    r.define("pantry-ha-button", First);
    expect(() => r.define("pantry-ha-button", class {})).not.toThrow();
  });

  it("still throws for a plain tag, so Home Assistant's own elements are left alone", () => {
    const r = new FakeRegistry();
    install(r);
    r.define("wa-spinner", class {});
    expect(() => r.define("wa-spinner", class {})).toThrow();
    r.define("my-plain-card", class {});
    expect(() => r.define("my-plain-card", class {})).toThrow();
  });
});

describe("the build's paths", () => {
  it("compares Vite's ids with folders on any system", () => {
    expect(inside("C:\\p\\frontend", "C:/p/frontend/src/panel.ts")).toBe(true);
    expect(inside("/p/frontend", "/p/frontend/src/panel.ts")).toBe(true);
    expect(inside("/p/frontend", "/p/frontend-old/panel.ts")).toBe(false);
    expect(inside("/p/frontend", "/p/node_modules/x/index.js")).toBe(false);
  });
});

describe("the kit's icon in Web Awesome", () => {
  it("is the icon element Web Awesome's elements use, and draws an @mdi/js path", async () => {
    expect(customElements.get("wa-icon")).toBe(KitWaIcon);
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

  it("draws Web Awesome's own icons, loaded when first drawn", async () => {
    const box = document.createElement("wa-checkbox") as HTMLElement & {
      checked: boolean;
      updateComplete: Promise<boolean>;
    };
    box.checked = true;
    document.body.append(box);
    await box.updateComplete;
    const icon = box.shadowRoot!.querySelector("wa-icon") as unknown as KitWaIcon;
    const icons = await loadSystemIcons();
    await icon.updateComplete;
    const drawn = icon.shadowRoot!.querySelector("svg")!;
    expect(drawn.outerHTML).toContain(icons.solid.check.match(/ d="([^"]+)"/)![1]);
    expect(drawn.getAttribute("aria-hidden")).toBe("true");
    expect(systemIcon(icons, "eye", "regular")).toBe(icons.regular.eye);
    expect(systemIcon(icons, "no-such-icon")).toBe(icons.regular["circle-question"]);
    box.remove();
  });
});
