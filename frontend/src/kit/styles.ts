// Shared styles on Home Assistant's theme variables (from ha-integration-kit; do not edit,
// `mise run kit:update` replaces frontend/src/kit/). Add them to a panel's styles:
//   static styles = [KitPanel.styles, cardStyles, buttonStyles, css`...`];

import { css } from "lit";

/** .card: a surface like Home Assistant's cards. */
export const cardStyles = css`
  .card {
    background: var(--ha-card-background, var(--card-background-color, #fff));
    border-radius: var(--ha-card-border-radius, 12px);
    border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, var(--divider-color));
    box-shadow: var(--ha-card-box-shadow, none);
    padding: 16px;
    margin-bottom: 16px;
  }
  .card h2 {
    margin: 0 0 12px;
    font-size: 18px;
    font-weight: 500;
  }
  .muted {
    color: var(--secondary-text-color);
  }
`;

/** button.primary and button.plain, in the theme's colours. */
export const buttonStyles = css`
  button.primary,
  button.plain {
    font: inherit;
    font-weight: 500;
    padding: 8px 16px;
    border-radius: 18px;
    border: 0;
    cursor: pointer;
  }
  button.primary {
    background: var(--primary-color);
    color: var(--text-primary-color, #fff);
  }
  button.plain {
    background: none;
    color: var(--primary-color);
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  button:focus-visible {
    outline: 2px solid var(--primary-color);
    outline-offset: 2px;
  }
`;
