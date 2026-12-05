// The icon element for Web Awesome in panels (from ha-integration-kit; do not edit,
// `mise run kit:update` replaces frontend/src/kit/). The kit's build uses it in place of Web
// Awesome's own icon element (tools/kit/scripts/webawesome.ts), so <wa-icon> draws MDI with no
// icon files to fetch: a panel's own icons as @mdi/js paths, Web Awesome's built-in icons
// (checkmarks, chevrons, close, ...) as their MDI counterparts.
//
//   import { mdiBabyBottle } from "@mdi/js";
//   html`<wa-icon .path=${mdiBabyBottle} label="Feeding"></wa-icon>`
//
// Without a label the icon is decorative (hidden from screen readers).

import {
  mdiAccount,
  mdiArrowDown,
  mdiArrowUp,
  mdiCalendarBlankOutline,
  mdiCheck,
  mdiChevronDoubleLeft,
  mdiChevronDoubleRight,
  mdiChevronDown,
  mdiChevronLeft,
  mdiChevronRight,
  mdiCircle,
  mdiClockOutline,
  mdiClose,
  mdiCloseCircleOutline,
  mdiClosedCaption,
  mdiClosedCaptionOutline,
  mdiCog,
  mdiContentCopy,
  mdiDotsHorizontal,
  mdiDotsVertical,
  mdiDragVertical,
  mdiEyedropper,
  mdiEyeOffOutline,
  mdiEyeOutline,
  mdiFastForward,
  mdiFile,
  mdiFileCode,
  mdiFileExcel,
  mdiFileImage,
  mdiFileMusic,
  mdiFilePdfBox,
  mdiFilePowerpoint,
  mdiFileVideo,
  mdiFileWord,
  mdiFilter,
  mdiFullscreen,
  mdiFullscreenExit,
  mdiGauge,
  mdiHelpCircleOutline,
  mdiMagnify,
  mdiMenu,
  mdiMinus,
  mdiPause,
  mdiPictureInPictureBottomRight,
  mdiPin,
  mdiPlay,
  mdiPlayCircle,
  mdiPlus,
  mdiRewind,
  mdiSkipNext,
  mdiSkipPrevious,
  mdiStar,
  mdiStarOutline,
  mdiSwapVertical,
  mdiTableColumn,
  mdiUpload,
  mdiVolumeHigh,
  mdiVolumeLow,
  mdiVolumeOff,
  mdiZipBox,
} from "@mdi/js";
import { css, html, LitElement, nothing, svg } from "lit";

declare const __KIT_WA_PREFIX__: string;

/** Web Awesome's own icons (its "system" set, Font Awesome names) as MDI. Regular variants
 * that differ are "regular:<name>". */
export const WEB_AWESOME_ICONS: Record<string, string> = {
  "angles-left": mdiChevronDoubleLeft,
  "angles-right": mdiChevronDoubleRight,
  "arrow-down": mdiArrowDown,
  "arrow-up": mdiArrowUp,
  backward: mdiRewind,
  "backward-step": mdiSkipPrevious,
  bars: mdiMenu,
  calendar: mdiCalendarBlankOutline,
  check: mdiCheck,
  "chevron-down": mdiChevronDown,
  "chevron-left": mdiChevronLeft,
  "chevron-right": mdiChevronRight,
  circle: mdiCircle,
  "circle-question": mdiHelpCircleOutline,
  "circle-xmark": mdiCloseCircleOutline,
  clock: mdiClockOutline,
  "closed-captioning": mdiClosedCaption,
  "closed-captioning-slash": mdiClosedCaptionOutline,
  compress: mdiFullscreenExit,
  copy: mdiContentCopy,
  ellipsis: mdiDotsHorizontal,
  "ellipsis-vertical": mdiDotsVertical,
  expand: mdiFullscreen,
  eye: mdiEyeOutline,
  "eye-slash": mdiEyeOffOutline,
  eyedropper: mdiEyedropper,
  file: mdiFile,
  "file-audio": mdiFileMusic,
  "file-code": mdiFileCode,
  "file-excel": mdiFileExcel,
  "file-image": mdiFileImage,
  "file-pdf": mdiFilePdfBox,
  "file-powerpoint": mdiFilePowerpoint,
  "file-video": mdiFileVideo,
  "file-word": mdiFileWord,
  "file-zipper": mdiZipBox,
  filter: mdiFilter,
  forward: mdiFastForward,
  "forward-step": mdiSkipNext,
  gauge: mdiGauge,
  gear: mdiCog,
  "grip-vertical": mdiDragVertical,
  indeterminate: mdiMinus,
  "magnifying-glass": mdiMagnify,
  minus: mdiMinus,
  pause: mdiPause,
  "picture-in-picture": mdiPictureInPictureBottomRight,
  play: mdiPlay,
  "play-circle": mdiPlayCircle,
  plus: mdiPlus,
  star: mdiStar,
  "regular:star": mdiStarOutline,
  "table-columns": mdiTableColumn,
  thumbtack: mdiPin,
  "up-down": mdiSwapVertical,
  upload: mdiUpload,
  user: mdiAccount,
  volume: mdiVolumeHigh,
  "volume-low": mdiVolumeLow,
  "volume-xmark": mdiVolumeOff,
  xmark: mdiClose,
};

export class KitWaIcon extends LitElement {
  static properties = {
    path: { attribute: false },
    name: { reflect: true },
    variant: {},
    label: {},
  };

  static styles = css`
    :host {
      box-sizing: content-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      vertical-align: -0.125em;
      width: 1.25em;
      height: 1em;
      min-width: 1.25em;
      min-height: 1em;
    }
    :host([auto-width]) {
      width: auto;
      min-width: 0;
    }
    svg {
      width: 1em;
      height: 1em;
      fill: currentColor;
      overflow: visible;
    }
  `;

  /** An @mdi/js path (or any 24x24 SVG path). */
  declare path: string | undefined;
  /** A Web Awesome icon name, as its elements use them (check, chevron-down, xmark, ...). */
  declare name: string | undefined;
  declare variant: string | undefined;
  /** What the icon means, for screen readers; without it the icon is decorative. */
  declare label: string | undefined;

  private get drawn(): string | undefined {
    if (this.path) return this.path;
    if (!this.name) return undefined;
    return WEB_AWESOME_ICONS[`${this.variant}:${this.name}`] ?? WEB_AWESOME_ICONS[this.name];
  }

  render() {
    const d = this.drawn;
    if (!d) return nothing;
    return html`<svg
      part="svg"
      viewBox="0 0 24 24"
      role=${this.label ? "img" : "presentation"}
      aria-label=${this.label || nothing}
      aria-hidden=${this.label ? nothing : "true"}
    >
      ${svg`<path d=${d}></path>`}
    </svg>`;
  }
}

const tag = `${__KIT_WA_PREFIX__}wa-icon`;
if (!customElements.get(tag)) customElements.define(tag, KitWaIcon);
export default KitWaIcon;
