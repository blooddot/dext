import type { UiRenderAdapter } from "../../rendering/renderAdapter.js";
import { IconButton } from "../input/nativeControls.js";

export interface FileReferenceChipDescriptor {
  label: string;
  title: string;
  openLabel: string;
  removeLabel: string;
}

export function fileReferenceChipDescriptor(label: string, title: string): FileReferenceChipDescriptor {
  return {
    label,
    title,
    openLabel: `Open ${label}`,
    removeLabel: `Remove ${label}`
  };
}

export function FileReferenceChip<E>(
  adapter: UiRenderAdapter<E>, descriptor: FileReferenceChipDescriptor,
  options: { modifierClass?: string; icon?: string; removable?: boolean; reference?: string } = {}
): { chip: E; open: E; remove?: E } {
  const { title, label, openLabel, removeLabel } = descriptor;
  const open = IconButton(adapter, options.icon ?? "file", openLabel, {
    class: "attachment-open", "data-open-file-reference": options.reference ?? false
  }, [adapter.element("span", { class: "attachment-label" }, [label])]);
  const remove = options.removable ? IconButton(adapter, "close", removeLabel, { class: "attachment-remove" }) : undefined;
  const chip = adapter.element("span", {
    class: options.modifierClass ? "attachment-chip " + options.modifierClass : "attachment-chip", title
  }, remove ? [open, remove] : [open]);
  return { chip, open, ...(remove && { remove }) };
}
