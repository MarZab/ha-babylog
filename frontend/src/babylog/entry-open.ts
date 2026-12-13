// The `entry-edit` request that opens <junior-entry-sheet>, and the helper that fires it. Kept in
// its own module (types only) so journal.ts and quicklog.ts can ask for the sheet without importing
// the element (which imports them back).

import type { Entry, EntryKind } from "./types.js";

/** What a tap asks the sheet to edit. */
export interface EntryRequest {
  kind: EntryKind;
  mode: "add" | "edit";
  entry?: Entry; // the entry (edit), or a seed (add)
  quick?: boolean; // open minimal: the primary control, the rest under "More"
  title?: string;
  subtitle?: string;
  day?: string | null; // a new entry's default day (else today)
  /** A running session being stopped: seed the end to now. */
  endNow?: boolean;
}

/** Fire the event the sheet-owning tab catches to open the sheet. */
export function openEntry(el: EventTarget, request: EntryRequest): void {
  el.dispatchEvent(new CustomEvent("entry-edit", { detail: request, bubbles: true, composed: true }));
}
