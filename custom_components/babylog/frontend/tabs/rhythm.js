// Rhythm tab (placeholder until it is built).

import { BASE_STYLE, JuniorTab, esc } from "../common.js";

class RhythmTab extends JuniorTab {
  load() {
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}</style><ha-card class="msg">${esc(this.ctx.baby?.name ?? "")}: Rhythm is coming.</ha-card>`;
  }
}

if (!customElements.get("junior-rhythm-tab")) customElements.define("junior-rhythm-tab", RhythmTab);
