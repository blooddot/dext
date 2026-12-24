import type { Children, UiRenderAdapter } from "../../rendering/renderAdapter.js";
import { Disclosure, DisclosureTrigger } from "./disclosure.js";
import { TraceChevron } from "./traceComponents.js";

export function renderInteractionSummary<E>(adapter: UiRenderAdapter<E>, title: string, fields: Children<E>): E {
  const summary = DisclosureTrigger(adapter, [TraceChevron(adapter), adapter.element("strong", {}, [title])]);
  const body = adapter.element("div", { class: "agent-input-disclosure-body" }, fields);
  return Disclosure(adapter, summary, [body], { class: "agent-input-disclosure" });
}
