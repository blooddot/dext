import { TraceIcon } from "../content/traceComponents.js";
import type { Children, ComponentAttributes, UiRenderAdapter } from "../../rendering/renderAdapter.js";

export function Button<E>(adapter: UiRenderAdapter<E>, attributes: ComponentAttributes, children: readonly (E | string)[] = []): E {
  return adapter.element("button", { type: "button", ...attributes }, children);
}

/** Name the action on the button. Its codicon is always decorative. */
export function IconButton<E>(
  adapter: UiRenderAdapter<E>, icon: string, label: string, attributes: ComponentAttributes = {}, children: Children<E> = []
): E {
  return Button(adapter, { "data-feedback": "compact", title: label, ...attributes, "aria-label": label }, [TraceIcon(adapter, icon), ...children]);
}

function choiceInput<E>(
  adapter: UiRenderAdapter<E>, type: "checkbox" | "radio", { class: className = false, ...attributes }: ComponentAttributes
): E {
  return adapter.element("input", { class: className, type, ...attributes }, []);
}

export function Checkbox<E>(adapter: UiRenderAdapter<E>, attributes: ComponentAttributes): E {
  return choiceInput(adapter, "checkbox", attributes);
}

export function Radio<E>(adapter: UiRenderAdapter<E>, attributes: ComponentAttributes): E {
  return choiceInput(adapter, "radio", attributes);
}

export function Label<E>(adapter: UiRenderAdapter<E>, attributes: ComponentAttributes, children: readonly (E | string)[]): E {
  return adapter.element("label", attributes, children);
}
