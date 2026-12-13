// Errors from Home Assistant as text (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/). A module of its own, so a card does not take the panel.

/** An error's text: Home Assistant rejects callWS with { code, message }. Never returns the
 * useless "[object Object]" (an error object with neither message nor code, such as a connection
 * drop mid-call) — a readable fallback instead, so it is never shown to a user. */
export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (err && typeof err === "object") {
    const { message, code } = err as { message?: unknown; code?: unknown };
    if (message) return String(message);
    if (code) return String(code);
  }
  if (err == null) return "Unknown error";
  const text = String(err);
  return text === "[object Object]" ? "Unknown error" : text;
}
