import type { MarkdownImageRequest, MarkdownImageResponse } from "../../features/conversations/contracts/protocol.js";
import { outputLinkReference } from "../../features/workspace/domain/outputLink.js";

/** Both streamed replies and restored cards insert Markdown as HTML. Resolve
 * images only when their turn becomes visible, using this document's host. */
export function registerMarkdownImages(api: { postMessage(message: MarkdownImageRequest): void }): void {
  if (customElements.get("dext-local-image")) return;
  const pending = new Map<string, Set<HTMLElement>>();
  const visible = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !(target instanceof HTMLElement) || !target.isConnected) continue;
      visible.unobserve(target);
      const source = target.dataset.source!;
      const waiting = pending.get(source);
      if (waiting) waiting.add(target);
      else {
        pending.set(source, new Set([target]));
        api.postMessage({ type: "resolveMarkdownImage", source });
      }
    }
  });

  customElements.define("dext-local-image", class extends HTMLElement {
    connectedCallback(): void {
      const source = this.dataset.source;
      if (!source || source.length > 8192 || !outputLinkReference(source) || this.querySelector("img")) return;
      if (!this.closest("a") && !this.querySelector("a")) {
        const link = document.createElement("a");
        link.href = source;
        link.textContent = this.textContent;
        link.title = "Open original image";
        this.replaceChildren(link);
      }
      visible.observe(this);
    }

    disconnectedCallback(): void {
      visible.unobserve(this);
      const source = this.dataset.source!;
      const waiting = pending.get(source);
      if (waiting?.delete(this) && !waiting.size) pending.delete(source);
    }
  });

  window.addEventListener("message", ({ data }: MessageEvent<MarkdownImageResponse>) => {
    if (data?.type !== "markdownImage") return;
    const waiting = pending.get(data.source);
    pending.delete(data.source);
    if (!waiting || !data.uri) return;
    for (const target of waiting) {
      const container = target.querySelector("a") ?? target;
      const image = new Image();
      image.alt = container.textContent ?? "";
      image.onload = () => container.replaceChildren(image);
      image.src = data.uri;
    }
  });
}
