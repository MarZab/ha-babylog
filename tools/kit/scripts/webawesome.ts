// From ha-integration-kit: `mise run kit:update` rewrites this file. Imported by vite.config.ts.
//
// Web Awesome in a panel, under the integration's own names. Home Assistant's page already has
// its own copy of Web Awesome registered as wa-button, wa-switch, ...; an element name can be
// registered once per page, and every integration bundles its own copy. So a panel writes Web
// Awesome's own names (<wa-button>, as in its docs) and the production build renames them, in
// Web Awesome's files and in the panel's code, to the integration's: wa-button becomes
// agenda-wa-button in agenda. Tests keep the plain names (there is no Home Assistant there).
//
// Renamed: element names only, where they mean an element. Not --wa-* variables, .wa-* classes
// or events (wa-show, and wa-select, which is also an element: events live in dist/events/).
// In the panel's code: <wa-x and </wa-x in templates, selectors in css`` blocks, and the
// strings given to querySelector(All), closest, matches, createElement and
// customElements.get/whenDefined. Write element names literally ("wa-" + name is not renamed).
//
// Web Awesome's icon element is replaced by the kit's (frontend/src/kit/wa-icon.ts): it draws
// an @mdi/js path (.path) and Web Awesome's own icons as MDI, with no icon files to fetch.
//
// Home Assistant's own Web Awesome elements (frontend/src/kit/ha/: ha-button, ha-switch, ...,
// Web Awesome's with the styles and defaults Home Assistant gives them) are renamed the same
// way in the panel's code: <ha-button> becomes agenda-ha-button. Only those: other ha-* names
// are left alone.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import type { Plugin } from "vite";

const PACKAGE = "@home-assistant/webawesome/dist/";

/** Web Awesome's element names (without wa-) and event names, from its custom-elements.json. */
export function webAwesomeNames(root: string): { elements: string[]; events: string[] } {
  const require = createRequire(resolve(root, "package.json"));
  const manifest = JSON.parse(readFileSync(require.resolve(`${PACKAGE}custom-elements.json`), "utf8"));
  const elements = new Set<string>();
  const events = new Set<string>();
  for (const module of manifest.modules ?? []) {
    for (const d of module.declarations ?? []) {
      if (d.tagName?.startsWith("wa-")) elements.add(d.tagName.slice(3));
      for (const e of d.events ?? []) if (e.name) events.add(e.name);
    }
  }
  return { elements: [...elements], events: [...events] };
}

/** The kit's Home Assistant elements (without ha-): frontend/src/kit/ha/<name>.ts. */
export function haNames(root: string): string[] {
  try {
    return readdirSync(resolve(root, "frontend/src/kit/ha"))
      .filter((f) => f.endsWith(".ts"))
      .map((f) => f.slice(0, -3));
  } catch {
    return [];
  }
}

/** `<family>-(name|...)`, longest first (so wa-dropdown-item is not read as wa-dropdown). */
const alternatives = (names: string[]) =>
  [...names].sort((a, b) => b.length - a.length).join("|") || "(?!)";

/** The renames, for Web Awesome's and the kit's Home Assistant element names (without wa- and
 * ha-) and the prefix ("agenda-"). */
export function renamer(elements: string[], prefix: string, ha: string[] = []) {
  const wa = alternatives(elements);
  const own = alternatives(ha);
  const anywhere = new RegExp(`(?<![-.\\w$])(wa-(?:${wa})|ha-(?:${own}))(?![-\\w])`, "g");
  const inLibrary = new RegExp(`(?<![-.\\w$])wa-(${wa})(?![-\\w])`, "g");
  const tag = new RegExp(`(</?)(wa-(?:${wa})|ha-(?:${own}))(?![-\\w])`, "g");
  const lookup =
    /\b(querySelector(?:All)?|closest|matches|createElement|customElements\.(?:get|whenDefined))(<[^>()]*>)?\(\s*(["'`])([^"'`]*)\3/g;
  const cssBlock = /\bcss`([^`]*)`/g;
  const all = (text: string) => text.replace(anywhere, `${prefix}$1`);
  return {
    /** A file of Web Awesome's: every element name of Web Awesome's. */
    library: (code: string) => code.replace(inLibrary, `${prefix}wa-$1`),
    /** The panel's own code: element names where they mean an element. */
    source: (code: string) =>
      code
        .replace(tag, `$1${prefix}$2`)
        .replace(cssBlock, (_m, body: string) => `css\`${all(body)}\``)
        .replace(
          lookup,
          (_m, fn: string, type: string | undefined, q: string, arg: string) =>
            `${fn}${type ?? ""}(${q}${all(arg)}${q}`,
        ),
  };
}

/** The Vite plugin. `domain` is the integration's; without one (tests) nothing is renamed. */
export function webAwesome(root: string, domain: string | undefined): Plugin {
  const icon = resolve(root, "frontend/src/kit/wa-icon.ts");
  const prefix = domain ? `${domain}-` : "";
  let rename: ReturnType<typeof renamer> | undefined;
  let names: ReturnType<typeof webAwesomeNames> | undefined;
  let ha: string[] = [];
  const library = (id: string) => id.includes(`/node_modules/${PACKAGE}`);
  return {
    name: "ha-integration-kit:webawesome",
    enforce: "pre",
    config: () => ({ define: { __KIT_WA_PREFIX__: JSON.stringify(prefix) } }),
    buildStart() {
      names = webAwesomeNames(root);
      ha = haNames(root);
      rename = prefix ? renamer(names.elements, prefix, ha) : undefined;
    },
    async resolveId(source, importer, options) {
      // Web Awesome's icon element, wherever it is imported from: the kit's
      if (!source.endsWith("icon/icon.js") || importer === icon) return null;
      const found = await this.resolve(source, importer, { ...options, skipSelf: true });
      return found?.id.endsWith(`${PACKAGE}components/icon/icon.js`) ? icon : null;
    },
    transform(code, id) {
      if (!rename) return null;
      const file = id.split("?")[0];
      if (library(file)) {
        if (file.includes(`${PACKAGE}events/`)) return null; // event names stay
        return { code: rename.library(code), map: null };
      }
      if (file.startsWith(resolve(root, "frontend")) && /\.[cm]?[jt]s$/.test(file)) {
        return { code: rename.source(code), map: null };
      }
      return null;
    },
    generateBundle(_options, bundle) {
      // Nothing may register or look up a plain wa-* name, or one of the kit's ha-* names, on
      // Home Assistant's page.
      if (!prefix || !names) return;
      const events = new Set(names.events);
      const left = new Set<string>();
      const plain = new RegExp(
        `["'\`](wa-(?:${alternatives(names.elements)})|ha-(?:${alternatives(ha)}))["'\`]`,
        "g",
      );
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const m of chunk.code.matchAll(plain)) {
          if (!events.has(m[1])) left.add(`${m[1]} (${chunk.fileName})`);
        }
      }
      if (left.size) this.error(`element names not renamed: ${[...left].join(", ")}`);
    },
  };
}
