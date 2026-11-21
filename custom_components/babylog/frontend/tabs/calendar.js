// Calendar tab (placeholder until it is built).

import { BASE_STYLE, JuniorTab, esc } from "../common.js";

class CalendarTab extends JuniorTab {
  load() {
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}</style><ha-card class="msg">${esc(this.ctx.baby?.name ?? "")}: Calendar is coming.</ha-card>`;
  }
}

if (!customElements.get("junior-calendar-tab")) customElements.define("junior-calendar-tab", CalendarTab);
