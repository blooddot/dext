import { createImage } from "../platform/browser/ui/media.js";
import { domUiAdapter } from "../platform/browser/ui/domUiAdapter.js";
import { ui } from "../shared/ui/api/uiComponents.js";
import { renderUiButton } from "../shared/ui/components/pageControls.js";
import type { DraftAttachment } from "../features/conversations/browser/composerController.js";

export interface ImageAttachmentHost {
  bar: HTMLElement;
  post: (message:
    | { type: "openFileReference"; reference: string }
    | { type: "deleteImageAttachment"; relativePath: string }) => void;
  removeReference: (relativePath: string) => void;
  /** The composer draft keeps the chips, so every change saves it. */
  onChanged: () => void;
}

/** A video attachment's chip shows its name: painting a still here would mean
 * decoding the file twice. */
const VIDEO_PATH = /\.(?:mp4|m4v|mov|webm)$/i;

/** Pasted-image chips above the Input. A chip stands for a file the turn already
 * refers to, so removing one never deletes the file. */
export class ImageAttachments {
  private readonly chips = new Map<string, HTMLElement>();
  private readonly files = new Map<string, DraftAttachment>();

  constructor(private readonly host: ImageAttachmentHost) {}

  add(relativePath: string, webviewUri: string, name: string): void {
    if (this.chips.has(relativePath)) return;
    // A video has no still to show without decoding it, so its chip is its name.
    const video = VIDEO_PATH.test(relativePath);
    const adapter = domUiAdapter(this.host.bar.ownerDocument);
    const label = `Open ${name}`;
    const preview = renderUiButton(adapter, ui.Button({ action: "preview", label }), {
      class: "image-attachment-preview", "aria-label": label,
      title: video ? `${label} (copied into Dext's attachments folder)` : label
    }, [video
      ? adapter.element("span", { class: "image-attachment-name" }, [name])
      : createImage(name, this.host.bar.ownerDocument, webviewUri)]);
    preview.addEventListener("click", () => this.host.post({ type: "openFileReference", reference: relativePath }));
    const remove = renderUiButton(adapter, ui.Button({
      action: "remove", icon: "close", iconOnly: true, label: `Remove ${name}`
    }), { class: "image-attachment-remove" });
    const chip = adapter.element("div", {
      class: video ? "image-attachment image-attachment-video" : "image-attachment"
    }, [preview, remove]);
    remove.addEventListener("click", () => {
      chip.remove();
      this.chips.delete(relativePath);
      this.host.bar.classList.toggle("hidden", this.chips.size === 0);
      this.files.delete(relativePath);
      this.host.removeReference(relativePath);
      this.host.post({ type: "deleteImageAttachment", relativePath });
    });
    this.host.bar.append(chip);
    this.host.bar.classList.remove("hidden");
    this.chips.set(relativePath, chip);
    this.files.set(relativePath, { relativePath, webviewUri, name });
    this.host.onChanged();
  }

  clear(): void {
    for (const chip of this.chips.values()) chip.remove();
    this.chips.clear();
    this.files.clear();
    this.host.bar.classList.add("hidden");
  }

  all(): DraftAttachment[] {
    return [...this.files.values()];
  }
}
