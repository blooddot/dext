import { motionAttributes } from "../../rendering/uiMotion.js";
import type { UiFormDefinition } from "../../contracts/uiForm.js";
import type { UiNode } from "../../contracts/uiView.js";
import type { UiRenderAdapter } from "../../rendering/renderAdapter.js";

type Sequence = Extract<UiNode, { type: "Steps" }>;
const icons = {
  completed: "check", skipped: "dash", failed: "close", blocked: "warning",
  paused: "debug-pause", waiting: "clock", pending: "", in_progress: ""
};

export function stepSummary({ items }: Sequence) {
  const running = items.findIndex(item => item.status === "in_progress");
  const current = running >= 0 ? running : items.findIndex(({ status }) =>
    status && status !== "completed" && status !== "skipped" && status !== "pending");
  const settled = items.filter(item => item.status === "completed" || item.status === "skipped").length;
  return { current, count: (current < 0 ? settled : current + 1) + " / " + items.length };
}

/** Older collapsible panels derived their header from the first sequence. */
export function legacyStepHeader<E>(adapter: UiRenderAdapter<E>, form: UiFormDefinition) {
  if (!form.collapsible || form.metaId || form.summaryId) return;
  const first = form.layout?.[0];
  if (first?.type !== "Steps") return;
  const { count, current } = stepSummary(first);
  const title = first.task ?? first.items[current]?.title;
  return { count, summary: title ? [legacyTask(adapter, first, current, title)] : [] };
}

function legacyTask<E>({ element }: UiRenderAdapter<E>, node: Sequence, current: number, title: string): E {
  const status = node.items[current]?.status ?? (node.items.every(item => item.status === "completed" || item.status === "skipped")
    ? node.items.some(item => item.status === "completed") ? "completed" : "skipped" : "pending");
  return element("div", { class: "step-task", "data-status": status }, [
    element("strong", {}, [title]),
    ...(node.statusLabel ? [element("span", { class: "step-status" }, [node.statusLabel])] : [])
  ]);
}

/** The same ordered list survives static history, display and interactive rendering. */
export function Steps<E>(adapter: UiRenderAdapter<E>, node: Sequence): E {
  const { element } = adapter;
  const { current } = stepSummary(node);
  return element("dext-ui-steps", { "data-orientation": node.orientation ?? "auto", ...motionAttributes(node.type, node.motion) }, [
    ...(node.task ? [legacyTask(adapter, node, current, node.task)] : []),
    element("ol", { role: "list" }, node.items.map(({ title, status }, index) => {
      const icon = status && icons[status];
      const hint = status?.replaceAll("_", " ");
      return element("li", {
        "data-status": status ?? "unknown", "aria-current": index === current ? "step" : false,
        "aria-label": hint ? title + ", " + hint : title, title: hint ?? false
      }, [
        element("span", { class: "step-marker", "aria-hidden": "true" }, icon
          ? [element("i", { class: "codicon codicon-" + icon }, [])] : [String(index + 1)]),
        element("span", { class: "step-label" }, [title])
      ]);
    }))
  ]);
}
