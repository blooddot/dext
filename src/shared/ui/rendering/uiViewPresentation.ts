import { motionAttributes } from "./uiMotion.js";
import type { UiSlot } from "../contracts/uiComposition.js";
import type { UiFormDefinition } from "../contracts/uiForm.js";
import { listItem, tableRows, tableTitles, uiViewResultSchema, type UiNode } from "../contracts/uiView.js";
import { renderActionMenu, renderUiButton, renderToolbar } from "../components/pageControls.js";
import { Overlay, Pagination, Tabs } from "../components/navigation/navigationComponents.js";
import { Disclosure, DisclosureTrigger } from "../components/content/disclosure.js";
import { Steps } from "../components/feedback/steps.js";
import { Skeleton, Toast, Progress, Alert, renderFeedback, Spinner } from "../components/feedback/feedbackComponents.js";
import { Button } from "../components/input/nativeControls.js";
import { Box, Grid, ScrollArea, Flex, FlexItem, Inline, Section, Stack } from "../components/layout/layoutComponents.js";
import {
  Code, CodeBlock, Markdown, Table, Tooltip, List, Tree, KeyValue, FileTree,
  Separator, Text, inertMarkdownText
} from "../components/content/contentComponents.js";
import { Diff } from "../components/content/diff.js";
import { TerminalOutput } from "../components/content/terminalOutput.js";
import { Trace, TraceIcon, renderTraceNode } from "../components/content/traceComponents.js";
import type { MarkupAdapter } from "./renderAdapter.js";

type Observe<E> = (node: UiSlot | UiNode, element: E) => void;

interface RenderContext<E> {
  fields?: Map<string, E>;
  summaryId?: string | undefined;
  labels?: Map<string, string> | undefined;
  bind?: Observe<E> | undefined;
  observe?: Observe<E> | undefined;
}

export function renderUiView<E>(adapter: MarkupAdapter<E>, payload: unknown, observe?: Observe<E>): E | undefined {
  const view = uiViewResultSchema.safeParse(payload);
  if (!view.success) return undefined;
  return renderTree(adapter, view.data.nodes, { observe });
}

/** Live controls and inert answer summaries occupy the same slots in the same tree. */
export function renderUiFields<E>(adapter: MarkupAdapter<E>, form: UiFormDefinition, fields: E[],
  bind?: (node: UiSlot | UiNode, element: E) => void): E[] {
  if (!form.layout) return fields;
  const slots = new Map(form.fields.map((field, index) => [field.id, fields[index]!]));
  const labels = !bind && form.actions.some(action => action.inline)
    ? new Map(form.actions.map(action => [action.id, action.label])) : undefined;
  return [renderTree(adapter, form.layout, { fields: slots, bind, labels, summaryId: form.summaryId })];
}

function renderTree<E>(adapter: MarkupAdapter<E>, nodes: (UiNode | UiSlot)[], context: RenderContext<E>): E {
  return adapter.element("div", { "data-script-view": true, "data-ui-body": !!context.fields }, nodes.map(node => {
    const element = renderUiNode(adapter, node, context);
    if (context.summaryId && node.type === "Inline" && node.id === context.summaryId) {
      return adapter.element("div", { class: "interaction-summary" }, [element]);
    }
    return node.type === "TraceLine" ? Trace(adapter, [element]) : element;
  }));
}

export function renderUiNode<E>(adapter: MarkupAdapter<E>, root: UiNode | UiSlot,
  { fields, bind, labels, observe }: RenderContext<E> = {}): E {
  function render(node: UiNode | UiSlot, sectionLevel: 3 | 4 | 5 | 6): E {
    const element = create(node, sectionLevel);
    bind?.(node, element);
    observe?.(node, element);
    return element;
  }
  function create(node: UiNode | UiSlot, sectionLevel: 3 | 4 | 5 | 6): E {
    const motionIds = "motion" in node && typeof node.motion === "object" && "timeline" in node.motion &&
      node.motion.timeline && "children" in node ? JSON.stringify(node.children.map(child =>
        "id" in child ? child.id : child.type === "Field" ? child.name : null)) : undefined;
    switch (node.type) {
      case "Menu": return bind ? renderActionMenu(adapter, node) : adapter.element("span", {}, [node.label]);
      case "Button": return bind ? renderUiButton(adapter, node, {
        class: "interaction-button" + (node.variant === "primary" ? " interaction-primary" : "")
      }) : adapter.element("span", {}, [node.intent === "submit" ? labels?.get(node.action) ?? node.label : node.label]);
      case "Box": return Box(adapter, node.children.map(child => render(child, sectionLevel)), node);
      case "Grid": return Grid(adapter, node.children.map(child => render(child, sectionLevel)), { ...node, motionIds });
      case "ScrollArea": return ScrollArea(adapter, node.children.map(child => render(child, sectionLevel)), node.label, node.maxHeight);
      case "Tree": return Tree(adapter, node.title, node.children.map(child => render(child, sectionLevel)), node.open, node.motion);
      case "List": {
        if ("dataSource" in node) return adapter.element("dext-ui-data", { "data-model": JSON.stringify(node) }, []);
        const list = List(adapter, node.children.map(child => render(child, sectionLevel)), node.ordered);
        if (!node.searchable && !node.pagination) return list;
        return adapter.element("dext-ui-data", { "data-model": JSON.stringify({
          type: "List", ordered: node.ordered, searchable: node.searchable, pagination: node.pagination, dataSource: []
        }) }, [list]);
      }
      case "Pagination": return Pagination(adapter, node.children.map(child => render(child, sectionLevel)), node.label, node.pageSize, node.value ?? node.defaultValue, node.total, node.motion);
      case "Popover":
      case "Drawer": return Overlay(adapter, node.children.map(child => render(child, sectionLevel)), node.label, node.type === "Drawer", node.motion);
      case "Toast": return Toast(adapter, node);
      case "Skeleton": return Skeleton(adapter, node.label, node.lines, node.motion);
      case "KeyValue": return KeyValue(adapter, node);
      case "Diff": return Diff(adapter, node);
      case "TerminalOutput": return TerminalOutput(adapter, node).body;
      case "FileTree": return FileTree(adapter, node.label, node.paths, !!bind && !!node.selectable, node.motion);
      case "Field": return fields!.get(node.name)!;
      case "Flex": return Flex(adapter, node.children.map(child => render(child, sectionLevel)), { ...node, motionIds });
      case "FlexItem": return FlexItem(adapter, node.children.map(child => render(child, sectionLevel)), node);
      case "Toolbar": return renderToolbar(adapter, node, {
        "data-ui": "toolbar", "data-compact": !!node.compact, "data-trailing": !!node.trailing
      }, child => render(child, sectionLevel));
      case "Tabs": return Tabs(adapter, node.label, node.children.map(tab => ({
        title: tab.title, children: tab.children.map(child => render(child, sectionLevel))
      })), node.selected ?? Math.max(0, node.children.findIndex((tab, index) =>
        (tab.value ?? String(index)) === (node.value ?? node.defaultValue))), node.motion);
      case "Disclosure": return Disclosure(adapter, DisclosureTrigger(adapter, [
        adapter.element("span", {}, [node.title]),
        adapter.element("span", { class: "disclosure-meta" }, [node.meta ?? ""])
      ]), [adapter.element("div", { class: "disclosure-body" }, node.children.map(child => render(child, sectionLevel)))],
        { "data-ui": "disclosure", ...motionAttributes(node.type, node.motion), open: !!node.open });
      case "Table": {
        const browse = node.motion !== "none" && !!node.rowKey || node.searchable || node.searchFields || node.filters?.length || node.pagination ||
          node.columns.some(column => typeof column !== "string" && column.sortable);
        // Bind live rows directly. Only tables with local controls take a browsing slot in both trees.
        if (bind) return adapter.element(browse ? "dext-ui-data" : "div", {}, []);
        const table = Table(adapter, node);
        return browse ? adapter.element("dext-ui-data", { "data-model": JSON.stringify(node) }, [table]) : table;
      }
      case "Tooltip": return Tooltip(adapter, node.label, node.text, node.motion);
      case "Steps": return Steps(adapter, node);
      case "Progress": return Progress(adapter, node);
      case "Stack":
        return Stack(adapter, node.children.map((child) => render(child, sectionLevel)), { motionIds, gap: node.gap, motion: node.motion });
      case "Inline":
        return Inline(adapter, node.children.map((child) => render(child, sectionLevel)), { motionIds, gap: node.gap, wrap: node.wrap, motion: node.motion });
      case "Card":
      case "Section": {
        const next = sectionLevel === 6 ? 6 : (sectionLevel + 1) as 4 | 5 | 6;
        return Section(adapter, node.children.map((child) => render(child, next)), {
          title: node.title, description: node.description, level: sectionLevel, attributes: { "data-card": node.type === "Card", ...motionAttributes(node.type, node.motion) }
        });
      }
      case "Loading":
      case "Empty":
      case "Badge":
        return renderFeedback(adapter, node);
      case "Trace":
      case "TraceLine":
        return renderTraceNode(adapter, node, undefined, node.children.map(child => render(child, sectionLevel)));
      case "TraceIcon":
      case "TraceTitle":
      case "TraceDescription":
        return renderTraceNode(adapter, node);
      case "Text":
        return adapter.element("span", { "data-ui-tone": node.tone ?? false, ...motionAttributes(node.type, node.motion) }, [Text(node.text)]);
      case "Markdown":
        return Markdown(adapter, node, { trustedLinks: false });
      case "Image":
      case "Video": {
        const label = node.type === "Image" ? node.alt : node.label;
        return adapter.element("dext-ui-media", {
          ...(node.type === "Image" && motionAttributes("Image", node.motion)), "data-preview": node.type === "Image" && !!node.preview, "data-source": node.src, "data-kind": node.type, "aria-label": label
        }, [label]);
      }
      case "Canvas":
        return adapter.element("dext-ui-canvas", { "data-drawing": JSON.stringify(node), role: "img", "aria-label": node.label }, [node.label]);
      case "Code":
        return Code(adapter, node.text, { "data-ui": "code" });
      case "CodeBlock":
        return adapter.element("div", { class: "output-copyable" }, [
          CodeBlock(adapter, node),
          Button(adapter, { class: "copy-button codicon codicon-copy", "aria-label": "Copy", title: "Copy", disabled: true })
        ]);
      case "Separator":
        return Separator(adapter);
      case "Spinner":
        return adapter.element("span", { "data-ui": "spinner", ...motionAttributes(node.type, node.motion) }, [Spinner(adapter, { class: "codicon codicon-loading" }), " ", node.label]);
      case "Alert": {
        const tone = node.tone ?? "info";
        const icon = tone === "success" ? "check" : tone === "error" || tone === "warning" ? tone : "info";
        return Alert(adapter, [TraceIcon(adapter, icon), adapter.element("span", {}, [node.text])],
          { role: false, "data-ui": "alert", "data-ui-tone": tone, ...motionAttributes(node.type, node.motion, tone) });
      }
    }
  }
  return render(root, 3);
}

export function uiViewText(payload: unknown): string {
  const view = uiViewResultSchema.safeParse(payload);
  if (!view.success) return "";
  const text = (node: UiNode): string => {
    switch (node.type) {
      case "Tabs": return [node.label, ...node.children.map(tab => [tab.title, ...tab.children.map(text)].join("\n"))].join("\n");
      case "Table": {
        return [node.label, tableTitles(node).join("\t"), ...tableRows(node).map(row => row.join("\t"))].join("\n");
      }
      case "Steps": return [node.task, node.statusLabel, ...node.items.map(item =>
        item.title + (item.status ? " (" + item.status + ")" : ""))].filter(Boolean).join("\n");
      case "Progress": return node.value === undefined ? node.label : `${node.label} ${node.value} / ${node.max ?? 100}`;
      case "Tooltip": return node.label + ": " + node.text;
      case "FileTree": return [node.label, ...node.paths].join("\n");
      case "KeyValue": return node.label + ": " + String(node.value);
      case "Loading":
      case "Skeleton": return node.label;
      case "Diff": return node.label + "\n" + node.patch;
      case "TerminalOutput": return node.label + "\n" + node.text;
      case "Tree": return [node.title, ...node.children.map(text)].join("\n");
      case "Disclosure": return [node.title, ...(node.meta ? [node.meta] : []), ...node.children.map(text)].join("\n");
      case "Pagination":
      case "Popover":
      case "Drawer":
      case "ScrollArea":
      case "Toolbar": return [node.label, ...node.children.map(text)].join("\n");
      case "List": return ("dataSource" in node ? node.dataSource.map(row => listItem(node, row)) : node.children)
        .map(text).filter(Boolean).join("\n");
      case "Grid":
      case "Box":
      case "Flex":
      case "FlexItem":
      case "Stack":
      case "Inline":
      case "Trace":
      case "TraceLine": return node.children.map(text).filter(Boolean).join("\n");
      case "Card":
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
