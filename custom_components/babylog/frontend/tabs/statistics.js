// Statistics tab (placeholder until it is built).

import { BASE_STYLE, JuniorTab, esc } from "../common.js";

class StatisticsTab extends JuniorTab {
  load() {
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}</style><ha-card class="msg">${esc(this.ctx.baby?.name ?? "")}: Statistics is coming.</ha-card>`;
  }
}

if (!customElements.get("junior-statistics-tab")) customElements.define("junior-statistics-tab", StatisticsTab);
