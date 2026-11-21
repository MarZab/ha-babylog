// Journal tab (placeholder until it is built).

import { BASE_STYLE, JuniorTab, esc } from "../common.js";

class JournalTab extends JuniorTab {
  load() {
    this.shadowRoot.innerHTML = `<style>${BASE_STYLE}</style><ha-card class="msg">${esc(this.ctx.baby?.name ?? "")}: Journal is coming.</ha-card>`;
  }
}

if (!customElements.get("junior-journal-tab")) customElements.define("junior-journal-tab", JournalTab);
