// Home Assistant's common/dom/open-modals.ts, which the kit's elements use (from
// ha-integration-kit; do not edit, `mise run kit:update` replaces frontend/src/kit/).
// Copied by the kit's tools/ha_elements.py from Home Assistant frontend 20261125.4,
// src/common/dom/open-modals.ts (Apache-2.0, https://github.com/home-assistant/frontend): its own
// code, with decorators applied as calls, the kit's import paths and the integration's element
// names.

// Containers of the open modal dialogs, in opening order. A child of a
// container is in the flat tree of its native modal `<dialog>`.
const OPEN_MODALS: HTMLElement[] = [];
const listeners = new Set<() => void>();

/**
 * Tracks a modal dialog. While a modal is open the browser makes everything
 * outside it inert, so an element that must stay interactive has to move into
 * the topmost container.
 */
export const setModalOpen = (container: HTMLElement, open: boolean) => {
  // A dialog removed right after it was opened still finishes opening
  // afterwards, which would move the toasts off the page.
  if (open && !container.isConnected) {
    return;
  }
  const index = OPEN_MODALS.indexOf(container);
  if (index === -1 && !open) {
    return;
  }
  if (index !== -1) {
    OPEN_MODALS.splice(index, 1);
  }
  if (open) {
    OPEN_MODALS.push(container);
  }
  listeners.forEach((listener) => listener());
};

export const getTopModal = (): HTMLElement | undefined =>
  OPEN_MODALS[OPEN_MODALS.length - 1];

export const subscribeOpenModals = (listener: () => void) => {
  listeners.add(listener);
};
