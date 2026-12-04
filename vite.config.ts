// From ha-integration-kit (do not edit, `mise run kit:update` replaces it).
// Builds every frontend/src/*.ts into custom_components/<DOMAIN>/frontend/<name>.js (Lit bundled,
// shared code in chunks/), the folder _kit/panel.py serves under a content hash; frontend/public/
// is copied as is (plain JS pages until they are ported). Tests: Vitest in happy-dom.
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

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
    logLevel: "warn",
    define: {
      // The kit's elements are registered under the integration's domain (src/kit/tags.ts);
      // in tests under plain kit-*.
      __KIT_DOMAIN__: JSON.stringify(command === "build" ? domain : ""),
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
      rolldownOptions: { output: { chunkFileNames: "chunks/[name]-[hash].js" } },
    },
    test: {
      root: resolve(root, "frontend"),
      environment: "happy-dom",
      include: ["test/**/*.test.ts"],
    },
  };
});
