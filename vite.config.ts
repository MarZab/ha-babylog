// From ha-integration-kit (do not edit, `mise run kit:update` replaces it).
// Builds every frontend/src/*.ts into custom_components/<DOMAIN>/frontend/<name>.js (Lit bundled,
// shared code in chunks/), the folder _kit/frontend.py serves under a content hash (the panel's
// and the cards' modules); frontend/public/ is copied as is (plain JS pages until they are
// ported). Web Awesome elements get the integration's own names in the build
// (tools/kit/scripts/webawesome.ts). Tests: Vitest in happy-dom.
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

import { IDEMPOTENT_DEFINE, webAwesome } from "./tools/kit/scripts/webawesome.ts";

const root = import.meta.dirname;
const src = resolve(root, "frontend/src");
const entries = Object.fromEntries(
  readdirSync(src)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
    .map((f) => [f.slice(0, -3), resolve(src, f)]),
);

export default defineConfig(({ command }) => {
  const domain = process.env.DOMAIN;
  if (command === "build" && !domain) throw new Error("DOMAIN is not set: build through mise");
  return {
    root: resolve(root, "frontend"),
    publicDir: resolve(root, "frontend/public"),
    plugins: [webAwesome(root, command === "build" ? domain : undefined)],
    logLevel: "warn",
    define: {
      // Lib mode leaves process.env.NODE_ENV in; npm packages that read it would fail in the
      // browser.
      ...(command === "build" ? { "process.env.NODE_ENV": JSON.stringify("production") } : {}),
    },
    build: {
      outDir: resolve(root, `custom_components/${domain}/frontend`),
      emptyOutDir: true,
      target: "es2022",
      minify: true,
      lib: { entry: entries, formats: ["es"], fileName: (_format, name) => `${name}.js` },
      // intro (not banner) so the shim sits after each chunk's imports yet before its own element
      // registrations, and every chunk carries it (a module may be evaluated twice on one page).
      rolldownOptions: {
        output: { chunkFileNames: "chunks/[name]-[hash].js", intro: IDEMPOTENT_DEFINE },
      },
    },
    // tests load packages as a browser would (Home Assistant's elements use browser-only exports)
    ...(command === "build"
      ? {}
      : { ssr: { resolve: { externalConditions: ["browser"], conditions: ["browser"] } } }),
    test: {
      root: resolve(root, "frontend"),
      environment: "happy-dom",
      include: ["test/**/*.test.ts"],
      setupFiles: ["test/kit/setup.ts"],
      // Web Awesome goes through Vite in tests too, so its icon element is the kit's
      server: { deps: { inline: [/@home-assistant\/webawesome/] } },
    },
  };
});
