// From ha-integration-kit: `mise run kit:update` rewrites this file. Imported by vite.config.ts.
//
// Web Awesome in a panel, under the integration's own names. Home Assistant's page already has
// its own copy of Web Awesome registered as wa-button, wa-switch, ...; an element name can be
// registered once per page, and every integration bundles its own copy. So a panel writes Web
// Awesome's own names (<wa-button>, as in its docs) and the production build renames them, in
// Web Awesome's files and in the panel's code, to the integration's: wa-button becomes
// pantry-wa-button in pantry. Tests keep the plain names (there is no Home Assistant there).
//
// Renamed: element names only, where they mean an element. Not --wa-* variables, .wa-* classes,
// names of parts (ha-input exports a part named wa-input: ::part(wa-input) styles it) or events
// (wa-show, and wa-select, which is also an element: events live in dist/events/).
// In the panel's code: <wa-x and </wa-x in templates, selectors in css`` blocks (also css``
// blocks inside them), and the strings given to querySelector(All), closest, matches,
// createElement and customElements.get/whenDefined. Write element names literally ("wa-" + name
// is not renamed); a name right after a ${...} is not renamed either (the kit's own
// `${__KIT_WA_PREFIX__}ha-button` already has the prefix).
//
// Web Awesome's icon element is replaced by the kit's (frontend/src/kit/wa-icon.ts): it draws
// an @mdi/js path (.path) and Web Awesome's own icons as MDI, with no icon files to fetch.
//
// An element name used as a CSS selector in a plain string (unsafeCSS(TEXT), a <style>'s text)
// is not renamed: the build warns about it (plainCssNames). Write such styles in css``.
//
// Home Assistant's own Web Awesome elements (frontend/src/kit/ha/: ha-button, ha-switch, ...,
// Web Awesome's with the styles and defaults Home Assistant gives them) are renamed the same
// way in the panel's code: <ha-button> becomes pantry-ha-button. Only those: other ha-* names
// are left alone.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { normalizePath, type Plugin } from "vite";

const PACKAGE = "@home-assistant/webawesome/dist/";

/** The integration a build is for: DOMAIN (mise sets it), else the only one in
 * custom_components, so `npx vite build` works without mise too. */
export function integrationDomain(root: string): string {
  if (process.env.DOMAIN) return process.env.DOMAIN;
  const dir = resolve(root, "custom_components");
  const found = readdirSync(dir).filter((d) => existsSync(resolve(dir, d, "manifest.json")));
  if (found.length !== 1) throw new Error("DOMAIN is not set: build through mise, or set it");
  return found[0];
}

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

/** A path or Vite id with forward slashes (Vite's ids are so on Windows too). */
const posix = (path: string) => normalizePath(path.replaceAll("\\", "/"));

/** Whether Vite's `id` is a file in `dir` (an OS path), on any system. */
export function inside(dir: string, id: string): boolean {
  const d = posix(dir).replace(/\/$/, "");
  const file = posix(id.split("?")[0]);
  return file.startsWith(`${d}/`);
}

/** The code right before a string that a lookup gets: querySelector(, closest<T>(, ... */
const LOOKUP =
  /\b(?:querySelector(?:All)?|closest|matches|createElement|customElements\.(?:get|whenDefined))(?:<[^>()]*>)?\(\s*$/;

/** The string literals given to lookups (by `literal`, see stringLiterals). */
function lookups(code: string, literals: ReturnType<typeof stringLiterals>): Set<number> {
  const found = new Set<number>();
  for (const s of literals) {
    if (s.part === 0 && LOOKUP.test(code.slice(Math.max(0, s.start - 81), s.start - 1))) {
      found.add(s.literal);
    }
  }
  return found;
}

/** `<family>-(name|...)`, longest first (so wa-dropdown-item is not read as wa-dropdown). */
const alternatives = (names: string[]) =>
  [...names].sort((a, b) => b.length - a.length).join("|") || "(?!)";

/** The renames, for Web Awesome's and the kit's Home Assistant element names (without wa- and
 * ha-) and the prefix ("pantry-"). */
export function renamer(elements: string[], prefix: string, ha: string[] = []) {
  const wa = alternatives(elements);
  const own = alternatives(ha);
  // not in ::part(...): those are names of parts, also when an element has the same name
  const anywhere = new RegExp(`(?<![-.\\w$]|::part\\([^)]*)(wa-(?:${wa})|ha-(?:${own}))(?![-\\w])`, "g");
  const inLibrary = new RegExp(`(?<![-.\\w$])wa-(${wa})(?![-\\w])`, "g");
  const tag = new RegExp(`(</?)(wa-(?:${wa})|ha-(?:${own}))(?![-\\w])`, "g");
  // a name at the start of a part after ${...} is not renamed: `${__KIT_WA_PREFIX__}ha-button`
  const all = (text: string, afterPart: boolean) =>
    text.replace(anywhere, (m: string, name: string, at: number) =>
      afterPart && at === 0 ? m : `${prefix}${name}`,
    );
  return {
    /** A file of Web Awesome's: every element name of Web Awesome's. */
    library: (code: string) => code.replace(inLibrary, `${prefix}wa-$1`),
    /** The panel's own code: element names where they mean an element. */
    source: (code: string) => {
      const literals = stringLiterals(code);
      const lookedUp = lookups(code, literals);
      let out = "";
      let at = 0;
      for (const s of literals) {
        if (!isCss(s.tag) && !lookedUp.has(s.literal)) continue;
        out += code.slice(at, s.start) + all(s.text, s.part > 0);
        at = s.start + s.text.length;
      }
      return (out + code.slice(at)).replace(tag, `$1${prefix}$2`);
    },
  };
}

/** A css`` tag (css, or lit.css and the like). */
const isCss = (tag: string) => tag === "css" || tag.endsWith(".css");

/** The string literals of some JavaScript or TypeScript: each one's text (as written, escapes
 * and all), where it starts, and the tag of a template literal (css, html, ...; "" for none).
 * A template literal with ${...} parts comes as its text parts: `literal` numbers the literal
 * they belong to, `part` counts them (0 for the first). Comments and regular expressions are
 * skipped; the code in ${...} is read too (its own strings are found). */
export function stringLiterals(
  code: string,
): { text: string; start: number; tag: string; literal: number; part: number }[] {
  const found: { text: string; start: number; tag: string; literal: number; part: number }[] = [];
  // template literals in a ${...}: depth, tag, literal, part
  const open: { braces: number; tag: string; literal: number; part: number }[] = [];
  let braces = 0;
  let literals = 0;
  let i = 0;
  const template = (from: number, tag: string, literal: number, part: number) => {
    // from the character after ` (or after the } of a ${...}) to the closing ` or the next ${
    let j = from;
    let text = "";
    while (j < code.length && code[j] !== "`") {
      if (code[j] === "\\") {
        text += code.slice(j, j + 2);
        j += 2;
      } else if (code[j] === "$" && code[j + 1] === "{") {
        found.push({ text, start: from, tag, literal, part });
        open.push({ braces, tag, literal, part: part + 1 });
        braces++;
        return j + 2;
      } else text += code[j++];
    }
    found.push({ text, start: from, tag, literal, part });
    return j + 1;
  };
  // a / that starts a regular expression: after an operator, a bracket or a keyword, not after
  // a value (a / b)
  const regexStart = (at: number) => {
    const before = code.slice(Math.max(0, at - 20), at).trimEnd();
    return (
      before === "" ||
      /[(,=:[!&|?{};}+\-*%<>~^]$/.test(before) ||
      /\b(?:return|typeof|case|in|of|void|delete|new|throw|yield|await|else|do)$/.test(before)
    );
  };
  // the end of a regular expression from its /, or -1 when it is none (no closing / on the line)
  const regexEnd = (from: number) => {
    let j = from + 1;
    let inClass = false;
    while (j < code.length && code[j] !== "\n") {
      if (code[j] === "\\") j++;
      else if (code[j] === "[") inClass = true;
      else if (code[j] === "]") inClass = false;
      else if (code[j] === "/" && !inClass) return j + 1;
      j++;
    }
    return -1;
  };
  while (i < code.length) {
    const c = code[i];
    if (c === "/" && code[i + 1] === "/") i = code.indexOf("\n", i) < 0 ? code.length : code.indexOf("\n", i);
    else if (c === "/" && code[i + 1] === "*") {
      const end = code.indexOf("*/", i + 2);
      i = end < 0 ? code.length : end + 2;
    } else if (c === "/" && regexStart(i) && regexEnd(i) > 0) {
      i = regexEnd(i);
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < code.length && code[j] !== c && code[j] !== "\n") j += code[j] === "\\" ? 2 : 1;
      const text = code.slice(i + 1, j);
      found.push({ text, start: i + 1, tag: "", literal: literals++, part: 0 });
      i = j + 1;
    } else if (c === "`") {
      const tag = /([\w$.]+)\s*$/.exec(code.slice(Math.max(0, i - 40), i))?.[1] ?? "";
      i = template(i + 1, tag, literals++, 0);
    } else if (c === "{") {
      braces++;
      i++;
    } else if (c === "}") {
      braces--;
      i++;
      if (open.length && braces === open[open.length - 1].braces) {
        const { tag, literal, part } = open.pop()!;
        i = template(i, tag, literal, part); // the rest of the same template literal
      }
    } else i++;
  }
  return found;
}

/** Web Awesome's and the kit's Home Assistant element names used as CSS selectors in plain
 * strings (unsafeCSS(TEXT), a style element's text): the build renames element names in
 * templates, css`` blocks and lookups only, so such a selector stops matching in production.
 * Returns each name and its line. Lookups (querySelector("wa-input")) are renamed: not listed. */
export function plainCssNames(
  code: string,
  elements: string[],
  ha: string[] = [],
): { name: string; line: number }[] {
  const name = new RegExp(
    // not after "/": a path ("../kit/wa-icon.js" in an import) is no selector
    `(?<![-.\\w$/]|<\\/?)(wa-(?:${alternatives(elements)})|ha-(?:${alternatives(ha)}))(?![-\\w])`,
    "g",
  );
  // a selector: the name followed by a class, id, attribute, pseudo-class or part, a combinator,
  // a comma or a rule's {; or after a space by one of those, by * or by a descendant's name
  // and then one of those ("wa-dialog .footer {", "wa-dialog footer {", "wa-dialog\n{")
  const selector = /^(?:[.#[:]|\s*[{,>~+]|\s+[*.#[:]|\s+[a-z][\w-]*\s*[{.#[:,>~+])/;
  const found: { name: string; line: number }[] = [];
  const literals = stringLiterals(code);
  const lookedUp = lookups(code, literals);
  for (const s of literals) {
    if (isCss(s.tag) || ["html", "svg"].includes(s.tag)) continue; // renamed, or not CSS
    if (lookedUp.has(s.literal)) continue;
    // CSS comments blanked out, escapes (\n, \t) read as spaces (same length: the lines stay
    // right)
    const text = s.text
      .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "))
      .replace(/\\[nrtf]/g, "  ");
    for (const m of text.matchAll(name)) {
      if (!selector.test(text.slice(m.index + m[0].length))) continue;
      const line = code.slice(0, s.start + m.index).split("\n").length;
      found.push({ name: m[1], line });
    }
  }
  return found;
}

/** Element names left plain in built code (the build's last check): <wa-x and </wa-x tags,
 * names in the strings given to lookups and customElements.define, and quoted names. A quoted
 * name that is also an event name (wa-select) counts only in a lookup: Web Awesome's events and
 * a panel's listeners keep it. */
export function leftoverNames(
  code: string,
  elements: string[],
  ha: string[],
  events: string[],
): string[] {
  const names = `wa-(?:${alternatives(elements)})|ha-(?:${alternatives(ha)})`;
  const isEvent = new Set(events);
  const found: string[] = [];
  for (const m of code.matchAll(new RegExp(`</?(${names})(?![-\\w])`, "g"))) found.push(m[1]);
  const call =
    /\b(?:querySelector(?:All)?|closest|matches|createElement|customElements\.(?:get|define|whenDefined))\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
  const name = new RegExp(`(?<![-.\\w$])(${names})(?![-\\w])`, "g");
  const inCalls: [number, number][] = [];
  for (const m of code.matchAll(call)) {
    inCalls.push([m.index, m.index + m[0].length]);
    for (const n of m[2].matchAll(name)) found.push(n[1]);
  }
  for (const m of code.matchAll(new RegExp(`(["'\`])(${names})\\1`, "g"))) {
    if (isEvent.has(m[2]) || inCalls.some(([a, b]) => m.index > a && m.index < b)) continue;
    found.push(m[2]);
  }
  return found;
}

/**
 * A build intro (vite.config.ts puts it at the top of every chunk, after its imports) that makes
 * the registration of the build's renamed elements idempotent. A panel's module can be evaluated
 * more than once on one Home Assistant page: Home Assistant reloads it after a HACS update while the
 * previous build's elements are still registered. The renamed Web Awesome and Home Assistant
 * elements self-register through Lit's customElement decorator, whose define() throws
 * "already been used" the second time, and the whole module (its shared chunk included) then fails
 * to evaluate — the panel shows nothing. A duplicate define of one of the build's renamed tags,
 * which carry the integration's prefix and so an infix "-wa-"/"-ha-" after it, becomes a no-op
 * instead, the first definition winning, exactly as the kit's own guarded registrations do. Home
 * Assistant's own elements, whose tags begin with the family rather than carry it as an infix, are
 * left to throw as before. It installs once (a marker on the registry) however many chunks carry
 * it. Written without a literal "wa-"/"ha-" element name so the build's leftover check ignores it.
 */
export const IDEMPOTENT_DEFINE =
  `(()=>{const r=globalThis.customElements;if(!r||r.__kitIdempotentDefine)return;` +
  `r.__kitIdempotentDefine=!0;const d=r.define;r.define=function(n,c,o){` +
  `if(typeof n==="string"&&/-(?:wa|ha)-/.test(n)&&r.get(n))return;return d.call(r,n,c,o)};})();`;

/** The Vite plugin. `domain` is the integration's; without one (tests) nothing is renamed. */
export function webAwesome(root: string, domain: string | undefined): Plugin {
  const icon = posix(resolve(root, "frontend/src/kit/wa-icon.ts"));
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
      if (!source.endsWith("icon/icon.js") || (importer && posix(importer) === icon)) return null;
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
      if (inside(resolve(root, "frontend"), file) && /\.[cm]?[jt]s$/.test(file)) {
        for (const { name, line } of plainCssNames(code, names?.elements ?? [], ha)) {
          this.warn(
            `${file}:${line}: ${name} as a CSS selector in a plain string is not renamed and ` +
              "will not match in the build: write it in a css`` block",
          );
        }
        return { code: rename.source(code), map: null };
      }
      return null;
    },
    generateBundle(_options, bundle) {
      // Nothing may register or look up a plain wa-* name, or one of the kit's ha-* names, on
      // Home Assistant's page.
      if (!prefix || !names) return;
      const left = new Set<string>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const name of leftoverNames(chunk.code, names.elements, ha, names.events)) {
          left.add(`${name} (${chunk.fileName})`);
        }
      }
      if (left.size) this.error(`element names not renamed: ${[...left].join(", ")}`);
    },
  };
}
