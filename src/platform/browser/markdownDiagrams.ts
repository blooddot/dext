import { domUiAdapter } from "./ui/domUiAdapter.js";
import { Disclosure, DisclosureTrigger } from "../../shared/ui/components/content/disclosure.js";
import type { DextMermaidRenderer } from "./mermaidRenderer.js";

const MERMAID_META = 'meta[name="dext-mermaid"]';
const NONCE_META = 'meta[name="dext-script-nonce"]';

let renderer: Promise<DextMermaidRenderer> | undefined;

/**
 * Load the shared Mermaid bundle once per document.
 *
 * `main.js` and `apiFlow.js` deliberately contain no Mermaid code. The host puts
 * the bundle's Webview URI and the document nonce in meta tags; the first diagram
 * appends a nonce-authorized script and every later diagram reuses the global it
 * installs. The conversation and API pages each pay for Mermaid only when a
 * diagram is actually rendered.
 */
function loadMermaidRenderer(): Promise<DextMermaidRenderer> {
  if (renderer) return renderer;
  const existing = (globalThis as typeof globalThis & { __dextMermaid?: DextMermaidRenderer }).__dextMermaid;
  if (existing) {
    renderer = Promise.resolve(existing);
    return renderer;
  }
  renderer = new Promise<DextMermaidRenderer>((resolve, reject) => {
    const url = document.querySelector<HTMLMetaElement>(MERMAID_META)?.content;
    if (!url) {
      reject(new Error("The shared Mermaid bundle is not configured for this page."));
      return;
    }
    const script = document.createElement("script");
    script.src = url;
    script.async = true;
    const nonce = document.querySelector<HTMLMetaElement>(NONCE_META)?.content;
    if (nonce) script.nonce = nonce;
    script.addEventListener("load", () => {
      const loaded = (globalThis as typeof globalThis & { __dextMermaid?: DextMermaidRenderer }).__dextMermaid;
      if (loaded) resolve(loaded);
      else reject(new Error("The shared Mermaid bundle did not register a renderer."));
    }, { once: true });
    script.addEventListener("error", () => reject(new Error("The shared Mermaid bundle could not be loaded.")), { once: true });
    document.head.append(script);
  }).catch((error: unknown) => {
    // A transient load failure must not poison every later diagram in this page.
    renderer = undefined;
    throw error;
  });
  return renderer;
}

/** Shared renderer for conversation Markdown and API execution flows. */
export async function renderMermaidSvg(source: string, root: HTMLElement): Promise<string> {
  return (await loadMermaidRenderer()).renderSvg(source, root);
}

/** Render loaded Mermaid without letting one bad diagram break the form. */
export function renderMarkdownDiagrams(root: HTMLElement): void {
  for (const code of root.querySelectorAll<HTMLElement>("pre > code.language-mermaid")) {
    if (code.closest("[data-script-view]")) continue;
    const pre = code.parentElement!;
    const source = code.textContent ?? "";
    const adapter = domUiAdapter(root.ownerDocument);
    const preview = adapter.element("div", { class: "markdown-diagram-preview", "aria-label": "Mermaid diagram" }, []);
    const status = adapter.element("p", { class: "markdown-diagram-status", role: "status" }, ["Rendering diagram…"]);
    const summary = DisclosureTrigger(adapter, ["Mermaid source"]);
    const details = Disclosure(adapter, summary, [], { open: true }) as HTMLDetailsElement;
    const diagram = adapter.element("div", { class: "markdown-diagram" }, [status, preview, details]);
    pre.replaceWith(diagram);
    details.append(pre);

    void (async () => {
      try {
        const svg = await renderMermaidSvg(source, root);
        if (!diagram.isConnected) return;
        preview.innerHTML = svg;
        status.remove();
        details.open = false;
        diagram.dataset.diagramState = "ready";
      } catch {
        status.textContent = "Unable to render diagram. Check the Mermaid source below.";
        details.open = true;
        diagram.dataset.diagramState = "error";
      }
    })();
  }
}

/**
 * Re-renders diagrams that are already on screen after the Dext appearance
 * changes. Mermaid inlines its palette into the SVG, so a CSS swap alone would
 * leave a dark diagram on Light (or the reverse). The source remains inside the
 * saved “Mermaid source” disclosure.
 */
export function rerenderMarkdownDiagrams(root: HTMLElement): void {
  for (const diagram of root.querySelectorAll<HTMLElement>(".markdown-diagram[data-diagram-state=\"ready\"]")) {
    const source = diagram.querySelector<HTMLElement>("pre > code.language-mermaid")?.textContent ?? "";
    const preview = diagram.querySelector<HTMLElement>(".markdown-diagram-preview");
    if (!source || !preview) continue;
    void renderMermaidSvg(source, root)
      .then((svg) => {
        if (diagram.isConnected && preview.isConnected) preview.innerHTML = svg;
      })
      .catch(() => undefined);
  }
}
