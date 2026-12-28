import { patchDisplay } from "../components/liveComponents.js";
import { definedUiProps, type UiView } from "../contracts/uiLive.js";
import { uiRenderArgumentsSchema, type UiViewResult } from "../contracts/uiView.js";

export interface UiRenderView extends UiView {
  updateContent(content: unknown): void;
}

/** Keep only the last valid snapshot. Recheck whole-tree limits after merging a small patch. */
export function createDisplayView(id: string, initial: UiViewResult,
  publish: (snapshot: UiViewResult, componentId?: string) => void): UiRenderView {
  let nodes = initial.nodes;
  function replace(content: unknown, componentId?: string): void {
    const next = uiRenderArgumentsSchema.parse(content, { jitless: true });
    publish({ kind: "view", nodes: next.nodes }, componentId);
    nodes = next.nodes;
  }
  return {
    id,
    updateContent: content => replace(content),
    updateComponent: (key, patch) => replace({ nodes: patchDisplay(nodes, key, definedUiProps(patch)) }, key)
  };
}
