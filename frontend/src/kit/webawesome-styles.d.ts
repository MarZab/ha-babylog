// From ha-integration-kit (do not edit, `mise run kit:update` replaces frontend/src/kit/).
// Web Awesome's utility stylesheets as Lit css, which ship without types: the Layout and Text
// pages' `import layout from "@home-assistant/webawesome/dist/styles/utilities/layout.css.js"`.
declare module "@home-assistant/webawesome/dist/styles/utilities/*.css.js" {
  import type { CSSResult } from "lit";

  const styles: CSSResult;
  export default styles;
}
