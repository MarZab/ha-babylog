// Errors from Home Assistant as text (from ha-integration-kit; do not edit, `mise run
// kit:update` replaces frontend/src/kit/). A module of its own, so a card does not take the panel.

/** An error's text: Home Assistant rejects callWS with { code, message }. */
export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const { message, code } = err as { message?: unknown; code?: unknown };
    if (message) return String(message);
    if (code) return String(code);
  }
  return String(err);
}
