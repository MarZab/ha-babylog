// Day tab (placeholder until it is built).

import { BASE_STYLE, JuniorTab, esc } from "../common.js";

class DayTab extends JuniorTab {
  load() {
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}</style><ha-card class="msg">${esc(this.ctx.baby?.name ?? "")}: Day is coming.</ha-card>`;
  }
}

if (!customElements.get("junior-day-tab")) customElements.define("junior-day-tab", DayTab);
