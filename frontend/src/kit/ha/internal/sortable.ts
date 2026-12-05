// In place of Home Assistant's resources/sortable.ts (frontend 20261125.4) for the kit's copies of
// its elements: Home Assistant's file with the type declaration of SortableJS's modular build it
// has elsewhere. From ha-integration-kit; do not edit, `mise run kit:update` replaces
// frontend/src/kit/.
import type Sortable from "sortablejs";
// @ts-ignore: @types/sortablejs has no types for the modular build
import SortableCore, { AutoScroll, OnSpill } from "sortablejs/modular/sortable.core.esm.js";

SortableCore.mount(OnSpill);
SortableCore.mount(new AutoScroll());

export default SortableCore as typeof Sortable;

export type { Sortable as SortableInstance };
