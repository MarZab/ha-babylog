// Home Assistant's common/dom/media_query.ts, which the kit's elements use (from
// ha-integration-kit; do not edit, `mise run kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.7,
// src/common/dom/media_query.ts (Apache-2.0, https://github.com/home-assistant/frontend): its own
// code, with decorators applied as calls, the kit's import paths and the integration's element
// names.

// @ts-nocheck: a parameter without a type
export type MediaQueriesListener = () => void;

/**
 * Attach a media query. Listener is called right away and when it matches.
 * @param mediaQuery media query to match.
 * @param listener listener to call when media query changes between match/unmatch
 * @returns function to remove the listener.
 */
export const listenMediaQuery = (
  mediaQuery: string,
  matchesChanged: (matches: boolean) => void
): MediaQueriesListener => {
  const mql = matchMedia(mediaQuery);
  const listener = (e) => matchesChanged(e.matches);
  mql.addEventListener("change", listener);
  matchesChanged(mql.matches);
  return () => mql.removeEventListener("change", listener);
};
