// The `entry-edit` request that opens <junior-entry-sheet>, and the helpers that fire it. Kept in
// its own module (types only) so journal.ts and quicklog.ts can ask for the sheet without importing
// the element (which imports them back).

import type { Entry, EntryKind } from "./types.js";

/** What a tap asks the sheet to edit. */
export interface EntryRequest {
  kind: EntryKind;
  mode: "add" | "edit";
  entry?: Entry; // the entry (edit), or a seed (add)
  quick?: boolean; // open minimal: the primary control, the rest under "Times and note"
  title?: string;
  subtitle?: string;
  day?: string | null; // a new entry's default day (else today)
  /** A running session being stopped: seed the end to now. */
  endNow?: boolean;
}

/** Add something: the sheet asks what first. */
export interface AddRequest {
  choose: true;
  day?: string | null;
}

const ask = (el: EventTarget, detail: EntryRequest | AddRequest): void => {
  el.dispatchEvent(new CustomEvent("entry-edit", { detail, bubbles: true, composed: true }));
};

/** Fire the event the sheet-owning tab catches to open the sheet. */
export const openEntry = (el: EventTarget, request: EntryRequest): void => ask(el, request);

/** The same for a new entry of a kind still to be chosen. */
export const openAdd = (el: EventTarget, day?: string | null): void => ask(el, { choose: true, day });
