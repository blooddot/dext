import { FileReferenceChip, type FileReferenceChipDescriptor } from "../../shared/ui/components/content/fileReferenceChip.js";
import { domUiAdapter } from "./ui/domUiAdapter.js";

export { fileReferenceChipDescriptor, type FileReferenceChipDescriptor } from "../../shared/ui/components/content/fileReferenceChip.js";

export interface FileReferenceChipOptions extends FileReferenceChipDescriptor {
  document: Document;
  modifierClass?: string;
  icon?: string;
  onOpen?: () => void;
  onRemove?: () => void;
  suppressPointerDown?: boolean;
}

export function createFileReferenceChip(options: FileReferenceChipOptions): HTMLElement {
  const { chip, open, remove } = FileReferenceChip(domUiAdapter(options.document), options, {
    ...options, removable: !!options.onRemove
  });

  if (options.suppressPointerDown) {
    for (const eventName of ["pointerdown", "mousedown"] as const) {
      chip.addEventListener(eventName, (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
    }
  }
  if (options.onOpen) {
    open.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      options.onOpen?.();
    });
  }
  if (remove) {
    remove.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      options.onRemove?.();
    });
  }
  return chip;
}
