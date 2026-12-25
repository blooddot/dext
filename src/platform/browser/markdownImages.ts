import { registerDataViews } from "./ui/dataComponents.js";
import { registerUiNavigation } from "./ui/navigation.js";
import { enablePreview, createImage, createVideo, loadImage, loadLocalVideo } from "./ui/media.js";
import { registerUiCanvas } from "./ui/canvas.js";
import { domUiAdapter } from "./ui/domUiAdapter.js";
import type { MarkdownImageRequest, MarkdownImageResponse } from "../../features/conversations/contracts/protocol.js";
import { outputLinkReference } from "../../features/workspace/domain/outputLink.js";

/** Both streamed replies and restored cards insert Markdown as HTML. Resolve
 * images only when their turn becomes visible, using this document's host. */
export function registerMarkdownImages(api: { postMessage(message: MarkdownImageRequest): void }): void {
  if (customElements.get("dext-local-image")) return;
  registerUiCanvas();
  registerUiNavigation();
  registerDataViews();
  const key = (source: string, video: boolean) => (video ? "video:" : "image:") + source;
  const pending = new Map<string, Set<HTMLElement>>();
  const visible = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !(target instanceof HTMLElement) || !target.isConnected) continue;
      visible.unobserve(target);
      const source = target.dataset.source!;
      const video = target.dataset.kind === "Video";
      const id = key(source, video);
      const waiting = pending.get(id);
      if (waiting) waiting.add(target);
      else {
        pending.set(id, new Set([target]));
        api.postMessage({ type: "resolveMarkdownImage", source, ...(video && { video: true }) });
      }
    }
  });

  const loads = new WeakMap<HTMLElement, AbortController>();
  class LocalMedia extends HTMLElement {
    disconnectedCallback(): void {
      visible.unobserve(this);
      const id = key(this.dataset.source!, this.dataset.kind === "Video");
      const waiting = pending.get(id);
      if (waiting?.delete(this) && !waiting.size) pending.delete(id);
      loads.get(this)?.abort();
      this.querySelector("video")?.remove();
      if (this.localName === "dext-ui-media") this.querySelector("img")?.remove();
    }
  }

  customElements.define("dext-ui-media", class extends LocalMedia {
    connectedCallback(): void {
      if (this.dataset.source && !this.firstElementChild) visible.observe(this);
    }
  });
  customElements.define("dext-local-image", class extends LocalMedia {
    connectedCallback(): void {
      const source = this.dataset.source;
      if (!source || source.length > 8192 || !outputLinkReference(source) || this.querySelector("img")) return;
      if (!this.closest("a") && !this.querySelector("a")) {
        const link = domUiAdapter(this.ownerDocument).element("a", {
          href: source, title: "Open original image"
        }, [this.textContent ?? ""]);
        this.replaceChildren(link);
      }
      visible.observe(this);
    }
  });

  window.addEventListener("message", ({ data }: MessageEvent<MarkdownImageResponse>) => {
    if (data?.type !== "markdownImage") return;
    const id = key(data.source, !!data.video);
    const waiting = pending.get(id);
    pending.delete(id);
    if (!waiting) return;
    for (const target of waiting) {
      if (target.localName === "dext-ui-media") {
        const label = target.getAttribute("aria-label") ?? "";
        const unavailable = (reason: string) => {
          loads.get(target)?.abort();
          target.textContent = label + " — " + reason;
        };
        if (!data.uri) { unavailable("File unavailable"); continue; }
        const controller = new AbortController();
        const { signal } = controller;
        loads.set(target, controller);
        if (data.video) {
          const video = createVideo(true);
          video.setAttribute("aria-label", label);
          target.replaceChildren(video);
          void loadLocalVideo(video, data.uri, signal).then(() => {
            if (!signal.aborted) video.onerror = () => unavailable(video.error?.message || "Video format unavailable");
          }, (error: unknown) => {
            if (!signal.aborted) unavailable(error instanceof Error ? error.message : "Video unavailable");
          });
        } else {
          const image = createImage(label);
          target.replaceChildren(image);
          void loadImage(image, data.uri, signal).then(() => {
            if (!signal.aborted && target.hasAttribute("data-preview")) enablePreview(target, image, signal);
          }).catch(() => { if (!signal.aborted) unavailable("Image unavailable"); });
        }
        continue;
      }
      if (!data.uri) continue;
      const container = target.querySelector("a") ?? target;
      const image = createImage(container.textContent ?? "");
      const controller = new AbortController();
      loads.set(target, controller);
      void loadImage(image, data.uri, controller.signal).then(() => {
        if (controller.signal.aborted) return;
        // Retain the decoded image when a streamed card is moved and reconnected.
        loads.delete(target);
        container.replaceChildren(image);
      }, () => { if (loads.get(target) === controller) loads.delete(target); });
    }
  });
}
