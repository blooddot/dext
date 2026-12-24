import type { UiSlot } from "../../contracts/uiComposition.js";
import type { UiFormDefinition } from "../../contracts/uiForm.js";
import { uiViewResultSchema, type UiNode } from "../../contracts/uiView.js";
import { Alert, Badge, Empty, Spinner } from "./feedback/feedbackComponents.js";
import { Button } from "./input/nativeControls.js";
import { Inline, Section, Stack } from "./layout/layoutComponents.js";
import {
  Code, CodeBlock, Markdown,
  Separator, Text, inertMarkdownText
} from "./content/contentComponents.js";
import { Trace, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "./content/traceComponents.js";
import type { MarkupAdapter } from "./renderAdapter.js";

export function renderUiView<E>(adapter: MarkupAdapter<E>, payload: unknown): E | undefined {
  const view = uiViewResultSchema.safeParse(payload);
  if (!view.success) return undefined;
  return renderTree(adapter, view.data.nodes);
}

/** Live controls and inert answer summaries occupy the same slots in the same tree. */
export function renderUiFields<E>(adapter: MarkupAdapter<E>, form: UiFormDefinition, fields: E[]): E[] {
  if (!form.layout) return fields;
  return [renderTree(adapter, form.layout, new Map(form.fields.map((field, index) => [field.id, fields[index]!])))];
}

function renderTree<E>(adapter: MarkupAdapter<E>, nodes: (UiNode | UiSlot)[], fields?: Map<string, E>): E {
  const render = (node: UiNode | UiSlot, sectionLevel: 3 | 4 | 5 | 6): E => {
    switch (node.type) {
      case "Field": return fields!.get(node.name)!;
      case "Stack":
        return Stack(adapter, node.children.map((child) => render(child, sectionLevel)), { gap: node.gap });
      case "Inline":
        return Inline(adapter, node.children.map((child) => render(child, sectionLevel)), { gap: node.gap, wrap: node.wrap });
      case "Section": {
        const next = sectionLevel === 6 ? 6 : (sectionLevel + 1) as 4 | 5 | 6;
        return Section(adapter, node.children.map((child) => render(child, next)), {
          title: node.title, description: node.description, level: sectionLevel
        });
      }
      case "Empty":
        return Empty(adapter, node.text);
      case "Trace":
        return Trace(adapter, node.children.map((child) => render(child, sectionLevel)), {}, node.ordered ? "ol" : "ul");
      case "TraceLine":
        return TraceLine(adapter, node.children.map((child) => render(child, sectionLevel)), {
          "data-status": node.status ?? false,
          "data-ui-tone": node.tone ?? false
        });
      case "TraceIcon":
        return TraceIcon(adapter, node.icon);
      case "TraceTitle":
        return TraceTitle(adapter, [node.text], { "data-ui": "trace-title" });
      case "TraceDescription":
        return TraceDescription(adapter, [node.text], { "data-ui": "trace-description", "data-ui-tone": node.tone ?? "muted" });
      case "Text":
        return adapter.element("span", { "data-ui-tone": node.tone ?? false }, [Text(node.text)]);
      case "Markdown":
        return Markdown(adapter, node.source, { trustedLinks: false });
      case "Image":
      case "Video": {
        const label = node.type === "Image" ? node.alt : node.label;
        return adapter.element("dext-ui-media", {
          "data-source": node.src, "data-kind": node.type, "aria-label": label
        }, [label]);
      }
      case "Canvas":
        return adapter.element("dext-ui-canvas", { "data-drawing": JSON.stringify(node), role: "img", "aria-label": node.label }, [node.label]);
      case "Code":
        return Code(adapter, node.text, { "data-ui": "code" });
      case "CodeBlock":
        return adapter.element("div", { class: "output-copyable" }, [
          CodeBlock(adapter, node.code),
          Button(adapter, { class: "copy-button codicon codicon-copy", "aria-label": "Copy", title: "Copy", disabled: true })
        ]);
      case "Separator":
        return Separator(adapter);
      case "Badge":
        return Badge(adapter, node.text, {
          "data-ui": "badge", "data-status": node.status ?? false, "data-ui-tone": node.tone ?? false
        });
      case "Spinner":
        return adapter.element("span", { "data-ui": "spinner" }, [Spinner(adapter, { class: "codicon codicon-loading" }), " ", node.label]);
      case "Alert": {
        const tone = node.tone ?? "info";
        const icon = tone === "error" || tone === "warning" ? tone : "info";
        return Alert(adapter, [TraceIcon(adapter, icon), node.text], { role: false, "data-ui": "alert", "data-ui-tone": tone });
      }
    }
  };
  return adapter.element("div", { "data-script-view": true, "data-ui-body": !!fields }, nodes.map((node) =>
    node.type === "TraceLine" ? Trace(adapter, [render(node, 3)]) : render(node, 3)));
}

export function uiViewText(payload: unknown): string {
  const view = uiViewResultSchema.safeParse(payload);
  if (!view.success) return "";
  const text = (node: UiNode): string => {
    switch (node.type) {
      case "Stack":
      case "Inline":
      case "Trace":
      case "TraceLine": return node.children.map(text).filter(Boolean).join("\n");
      case "Section": return [node.title, node.description, ...node.children.map(text)].filter(Boolean).join("\n");
      case "Markdown": return inertMarkdownText(node.source);
      case "CodeBlock": return node.code;
      case "Image": return node.alt;
      case "Video":
      case "Canvas":
      case "Spinner": return node.label;
      case "Separator":
      case "TraceIcon": return "";
      default: return node.text;
    }
  };
  return view.data.nodes.map(text).filter(Boolean).join("\n\n");
}
