import "../../../platform/browser/webviewValidation.js";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";
import { registerUiCanvas } from "../../../platform/browser/ui/canvas.js";
import { InteractionDialog } from "../../../platform/browser/ui/interactionDialog.js";
import { InteractionForm } from "../../../platform/browser/ui/interactionForm.js";
import { createImage, createVideo, enablePreview } from "../../../platform/browser/ui/media.js";
import { Disclosure, DisclosureTrigger } from "../../../shared/ui/components/content/disclosure.js";
import { Input } from "../../../shared/ui/components/input/formComponents.js";
import { renderTextControl, renderUiButton } from "../../../shared/ui/components/pageControls.js";
import { ui, UI_COMPONENTS } from "../../../shared/ui/api/uiComponents.js";
import { categories, compositions, galleryExample, isGalleryName, parseGalleryCode, type ExampleName } from "../presentation/uiGallery.js";

registerUiCanvas();
const adapter = domUiAdapter(document);
const { element } = adapter;
let selected: ExampleName = "Progress";
let query = "";
const collapsed = new Set<string>();
// Keep only the current example's source in this Webview, never preview answers or files.
let draft: string | undefined;

function button(action: string, label: string, run: () => void): HTMLButtonElement {
  const control = renderUiButton(adapter, ui.Button({ action, label }), { "data-gallery-action": action }) as HTMLButtonElement;
  control.onclick = run;
  return control;
}

/** Swatches inherit the active palette, even when the host changes theme mid-preview. */
function designTokens(): HTMLElement {
  const groups = [
    ["Colors", "ui", ["background", "surface", "surface-raised", "input", "border-default", "focus", "fg", "muted",
      "accent", "info", "success", "warning", "danger", "disabled", "selection"]],
    ["Typography", "font", ["task", "title", "section", "body", "control", "caption", "status"]],
    ["Spacing", "space", ["xs", "sm", "md", "lg", "xl", "2xl"]],
    ["Corners", "ui", ["radius-small", "radius", "radius-card", "radius-dialog"]],
    ["Controls", "ui", ["control", "compact", "icon-control", "icon"]]
  ] as const;
  const styles = getComputedStyle(document.body);
  return element("div", { class: "gallery-detail gallery-tokens" }, [
    element("h1", {}, ["Design Tokens"]),
    element("p", {}, ["Shared values for the active Dext theme. Use the matching component in your workflow."]),
    ...groups.map(([heading, prefix, names]) => element("section", {}, [
      element("div", { class: "gallery-row" }, [element("h2", {}, [heading])]),
      element("dl", { "data-samples": heading }, names.map(name => {
        const token = "--dext-" + prefix + "-" + name;
        const sample = element("span", { "aria-hidden": "true" }, [prefix === "font" ? "Aa" : ""]);
        sample.style.setProperty("--sample", "var(" + token + ")");
        if (name === "icon") sample.className = "codicon codicon-settings-gear";
        const size = heading === "Colors" ? "" : styles.getPropertyValue(token).trim();
        return element("div", {}, [
          element("dt", {}, [element("code", {}, [token])]),
          element("dd", {}, [sample, size])
        ]);
      }))
    ]))
  ]);
}

// Local files are never put into example properties, host messages or saved view state.
function mediaPicker(target: HTMLElement, signal: AbortSignal): HTMLElement {
  const image = target.dataset.kind === "Image";
  const picker = Input(adapter, { type: "file", accept: image ? "image/*" : "video/*", "aria-label": "Preview local file" }) as HTMLInputElement;
  let url: string | undefined;
  const release = () => { if (url) URL.revokeObjectURL(url); };
  signal.addEventListener("abort", release);
  picker.onchange = () => {
    const file = picker.files?.[0];
    if (!file) return;
    release();
    url = URL.createObjectURL(file);
    const media = image ? createImage(target.ariaLabel ?? "") : createVideo(true);
    media.src = url;
    if (target.hasAttribute("data-preview") && media instanceof HTMLImageElement) enablePreview(target, media, signal);
    target.replaceChildren(media);
  };
  return element("div", { class: "gallery-file" }, [picker, "Local preview only. Set src to the workspace path for your script."]);
}

function preview(root: HTMLElement, example: ReturnType<typeof parseGalleryCode>): () => void {
  const controller = new AbortController();
  const status = element("div", { class: "gallery-event", role: "status" }, []);
  const form = new InteractionForm(example.definition, result => { status.textContent = result.status; });
  const dialog = example.definition.presentation === "dialog" ? new InteractionDialog(form) : undefined;
  form.onAction = result => {
    status.textContent = "Action · " + (result.action ?? result.status);
    dialog?.close();
  };
  form.onCancel = () => { status.textContent = "Cancelled"; dialog?.close(); };
  form.onChange = change => { status.textContent = "Change · " + change.name; };
  form.onEvent = event => { status.textContent = (event.event ?? (event.value === undefined ? "click" : "change")) + " · " + event.id; };
  const content: HTMLElement[] = dialog ? [button("open", "Open dialog", () => dialog.open()), dialog.element] : [form.element];
  for (const target of form.element.querySelectorAll<HTMLElement>("dext-ui-media")) {
    content.unshift(mediaPicker(target, controller.signal));
  }
  root.dataset.mode = example.mode;
  root.replaceChildren(...content, status);
  return () => { controller.abort(); dialog?.close(); form.disable(); };
}

export function mountUiGallery(
  root: HTMLElement, post: (message: unknown) => void, createEditor: (parent: HTMLElement) => editor.IStandaloneCodeEditor
): () => void {
  const search = renderTextControl(adapter, ui.SearchInput({
    name: "filter", label: "Search components", placeholder: "Find a component…", defaultValue: query
  })) as HTMLInputElement;
  const list = element("div", { class: "gallery-list" }, []);
  const title = element("h1", {}, []);
  const mode = element("span", { class: "gallery-mode" }, []);
  const description = element("p", {}, []);
  const stage = element("div", { class: "gallery-preview" }, []);
  const narrow = button("narrow", "320 px", () => {
    narrow.ariaPressed = String(stage.toggleAttribute("data-narrow"));
  });
  narrow.title = "Constrain preview width to 320 px";
  narrow.ariaPressed = "false";
  const error = element("div", { role: "alert", id: "gallery-error", class: "gallery-error" }, []);
  const feedback = element("span", { role: "status" }, []);
  const container = element("div", { class: "code-editor gallery-code", role: "group", "aria-describedby": "gallery-error" }, []);
  let guideRequest: string | undefined;
  const guide = button("guide", "UI Guide", () => {
    guideRequest = crypto.randomUUID();
    post({ type: "resourceGalleryAction", requestId: guideRequest, action: "guide" });
  });
  guide.title = "Open the Dext UI Guide";
  const reset = button("reset", "Reset", () => show(selected));
  const copy = button("copy", "Copy", () => send("copy"));
  const insert = button("insert", "Insert in Input", () => send("insert"));
  const row = (...controls: HTMLElement[]) => element("div", { class: "gallery-row" }, controls);
  const section = (heading: string, controls: HTMLElement[], ...body: HTMLElement[]) =>
    element("section", {}, [row(element("h2", {}, [heading]), ...controls), ...body]);
  const detail = element("div", { class: "gallery-detail" }, [
    row(title, mode, guide), description, section("Live preview", [narrow], stage),
    section("TypeScript", [feedback, reset, copy, insert], container, error)
  ]);
  const tokens = button("tokens", "Design Tokens", () => toggleTokens(!detail.hidden));
  tokens.ariaPressed = "false";
  root.replaceChildren(element("aside", {}, [search, tokens, list]), detail);

  function toggleTokens(open: boolean): void {
    detail.hidden = open;
    tokens.ariaPressed = String(open);
    if (open) root.append(designTokens());
    else root.querySelector(".gallery-tokens")?.remove();
    for (const item of list.querySelectorAll("button")) item.ariaPressed = String(!open && item.textContent === selected);
  }

  const code = createEditor(container);
  code.onDidChangeModelContent(({ isFlush, versionId }) => {
    // setValue resets the example synchronously. Let typing and IME edits finish
    // before mounting a nested Editor can change Monaco's active input.
    if (isFlush) update();
    else queueMicrotask(() => {
      if (code.getModel()?.getVersionId() === versionId) update();
    });
  });
  let dispose: (() => void) | undefined;
  let pending: { requestId: string; action: string } | undefined;
  function send(action: string): void {
    pending = { action, requestId: crypto.randomUUID() };
    copy.disabled = insert.disabled = true;
    feedback.textContent = "Working…";
    post({ type: "resourceGalleryAction", ...pending, code: code.getValue() });
  }
  function result({ data }: MessageEvent<{ type: string; requestId: string; ok: boolean }>): void {
    if (data?.type !== "resourceGalleryResult") return;
    if (guideRequest && data.requestId === guideRequest) {
      guideRequest = undefined;
      if (!data.ok) feedback.textContent = "Could not open the UI Guide.";
      return;
    }
    if (!pending || data.requestId !== pending.requestId) return;
    feedback.textContent = data.ok ? (pending.action === "copy" ? "Copied" : "Sent to Input") : "Failed. Try again.";
    pending = undefined;
    copy.disabled = insert.disabled = false;
  }
  function update(): void {
    pending = undefined;
    feedback.textContent = "";
    try {
      const example = parseGalleryCode(code.getValue());
      const cleanup = preview(stage, example);
      dispose?.();
      dispose = cleanup;
      container.ariaInvalid = "false";
      error.textContent = "";
      mode.textContent = "ui." + example.mode + "()";
      copy.disabled = insert.disabled = false;
    } catch (cause) {
      container.ariaInvalid = "true";
      copy.disabled = insert.disabled = true;
      const issue = (cause as { issues?: { path: string[]; message: string }[] }).issues?.[0];
      error.textContent = issue ? issue.path.join(".") + " · " + issue.message : String(cause).slice(0, 240);
    }
  }
  function show(name: ExampleName): void {
    selected = name;
    toggleTokens(false);
    title.textContent = isGalleryName(name) ? "ui." + name : name;
    description.textContent = isGalleryName(name) ? UI_COMPONENTS[name] : compositions[name].description;
    code.setValue(galleryExample(name));
    code.setScrollPosition({ scrollTop: 0, scrollLeft: 0 });
  }
  function rememberGroups(): void {
    if (query.trim()) return;
    for (const group of list.querySelectorAll("details")) {
      const label = group.querySelector("summary")!.textContent;
      if (group.open) collapsed.delete(label);
      else collapsed.add(label);
    }
  }
  function filter(): void {
    rememberGroups();
    query = search.value;
    const term = query.trim().toLowerCase();
    list.replaceChildren();
    for (const [group, names] of Object.entries(categories)) {
      const matches = names.filter(name => (group + " ui." + name).toLowerCase().includes(term));
      if (!matches.length) continue;
      const items = matches.map(name => {
        const item = button("select", name, () => {
          if (selected !== name) show(name);
          else if (detail.hidden) toggleTokens(false);
        });
        if (!isGalleryName(name)) item.dataset.surface = compositions[name].surface.type;
        item.ariaPressed = String(!detail.hidden && name === selected);
        return item;
      });
      list.append(Disclosure(adapter, DisclosureTrigger(adapter, [group]), items, { open: !!term || !collapsed.has(group) }));
    }
    if (!list.childElementCount) list.textContent = "No matching components";
  }
  search.oninput = filter;
  filter();
  show(selected);
  if (draft !== undefined && draft !== code.getValue()) code.setValue(draft);
  const active = list.querySelector<HTMLElement>('[aria-pressed="true"]');
  if (active) {
    const bounds = active.getBoundingClientRect(), viewport = list.getBoundingClientRect();
    list.scrollTop += bounds.top - viewport.top - list.clientHeight / 2;
    list.scrollLeft += bounds.left - viewport.left - list.clientWidth / 2;
  }
  window.addEventListener("message", result);
  return () => {
    draft = code.getValue();
    code.dispose();
    rememberGroups();
    window.removeEventListener("message", result);
    dispose?.();
  };
}
