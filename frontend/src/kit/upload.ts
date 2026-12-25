// Sending a file to Home Assistant (from ha-integration-kit; do not edit, `mise run kit:update`
// replaces frontend/src/kit/).
//
//   const { id } = await upload<{ id: string }>(this.hass!, "/api/pantry/photo", file);
//
// Resolves with the view's JSON, undefined when it answers nothing. Rejects with an UploadError: its
// message can be shown as it is, its `why` says what happened.

import { language } from "./dates.js";
import { translator } from "./i18n.js";
import type { HomeAssistant } from "./types.js";

const TEXTS = {
  en: {
    lost: "The connection was lost while the file was being sent",
    too_large: "The file is too large for the server or a proxy in front of it",
    blocked: "The server or a proxy in front of it did not take the file (status {status})",
  },
  sl: {
    lost: "Povezava je bila prekinjena med pošiljanjem datoteke",
    too_large: "Datoteka je prevelika za strežnik ali posrednika pred njim",
    blocked: "Strežnik ali posrednik pred njim datoteke ni sprejel (stanje {status})",
  },
};

/** `lost`: no answer, the file may have arrived. `refused`: Home Assistant said no, in its own words.
 * `blocked`: the answer is not the integration's, such as a proxy's error page. */
export type UploadFailure = "lost" | "refused" | "blocked";

export class UploadError extends Error {
  constructor(
    readonly why: UploadFailure,
    message: string,
    /** The HTTP status; none when no answer came. */
    readonly status?: number,
    /** With `refused`: the error's translation key and placeholders, if any, for
     * hass.localize(`component.<domain>.exceptions.<code>.message`, placeholders). */
    readonly code?: string,
    readonly placeholders?: Record<string, string>,
  ) {
    super(message);
    this.name = "UploadError";
  }
}

/** POST a file (the request's body), or a FormData with more fields, to a view of the integration. */
export async function upload<T = unknown>(
  hass: HomeAssistant,
  path: string,
  body: Blob | FormData,
): Promise<T> {
  const t = translator(TEXTS, language(hass));
  // the browser sets a form's type, with its boundary
  const headers: Record<string, string> =
    body instanceof FormData ? {} : { "Content-Type": body.type || "application/octet-stream" };
  let status: number;
  let ok: boolean;
  let text: string;
  try {
    const response = await hass.fetchWithAuth!(path, { method: "POST", body, headers });
    ({ status, ok } = response);
    text = await response.text();
  } catch {
    throw new UploadError("lost", t("lost"));
  }
  if (ok && !text) return undefined as T;
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    // not the integration's answer, even with status 200 (a sign-in page)
    throw new UploadError("blocked", t(status === 413 ? "too_large" : "blocked", { status }), status);
  }
  if (ok) return answer as T;
  const { message, code, placeholders } = (answer ?? {}) as Partial<UploadError>;
  if (typeof message === "string" && message)
    throw new UploadError("refused", message, status, code, placeholders);
  throw new UploadError("blocked", t(status === 413 ? "too_large" : "blocked", { status }), status);
}
