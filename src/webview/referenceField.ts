import { domUiAdapter } from "../platform/browser/ui/domUiAdapter.js";
import { ui } from "../shared/ui/api/uiComponents.js";
import { monaco } from "./monacoEnvironment.js";
import { ReferenceEditor, type ReferenceEditorOptions } from "./referenceEditor.js";
import { referenceInsertion } from "../platform/browser/fileDrop.js";
import type { InteractionReferenceField, InteractionReferenceFieldOptions } from "../platform/browser/ui/interactionControls.js";

/** A plain-text answer or queued draft. Only single-line answers submit on Enter. */
export class ReferenceField extends ReferenceEditor implements InteractionReferenceField {
  constructor(
    services: Omit<ReferenceEditorOptions, "parent">,
    private readonly field: InteractionReferenceFieldOptions
  ) {
    const parent = domUiAdapter(document).element("div", {
      class: "interaction-reference-field" + (field.multiline ? "" : " interaction-reference-line")
    }, []);
    super({ ...services, parent }, ui.Editor({
      mode: "text", name: "answer", label: field.ariaLabel, placeholder: field.placeholder, wordWrap: field.multiline
    }), {
      lineHeight: 20,
      lineDecorationsWidth: 10,
      tabFocusMode: true, scrollbar: { vertical: field.multiline ? "auto" : "hidden", horizontal: "hidden" },
      renderValidationDecorations: "off", overviewRulerLanes: 0, padding: { top: 5, bottom: 5 },
      autoIndent: "none", quickSuggestions: false
    }, field.value);
    if (field.required) parent.querySelector("textarea")?.setAttribute("aria-required", "true");
    if (!field.multiline) {
      // A single-line answer takes no line break: Enter submits, Shift+Enter does
      // what it did in the input this replaced.
      const submit = (): void => { if (!this.view.inComposition) this.element.closest("form")?.requestSubmit(); };
      this.disposables.push(this.view.addAction({ id: "dext.form.submit", label: "Submit", keybindings: [monaco.KeyCode.Enter], precondition: "editorTextFocus", run: submit }));
      this.disposables.push(this.view.addAction({ id: "dext.form.noNewline", label: "No line break", keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.Enter], precondition: "editorTextFocus", run: () => {} }));
    }
  }

  protected sourceChanged(): void {
    this.field.onChange();
    if (!this.field.multiline) queueMicrotask(() => this.collapseLines());
  }

  protected referenceEdit(from: number, to: number, expressions: readonly string[]) {
    const edit = referenceInsertion(this.editSource, from, to, expressions);
    const text = edit.value.slice(from, edit.caret);
    return { from, to, text, cursorOffset: text.length };
  }

  value(): string { return this.source; }

  clear(): void {
    if (!this.destroyed && this.model.getValueLength()) this.resetSource("");
  }

  disable(): void {
    this.destroy();
    this.element.replaceChildren();
  }

  /** A single-line answer cannot hold a line break: a multi-line paste keeps its
   * words and loses its newlines, like the input this field replaces. */
  private collapseLines(): void {
    if (this.destroyed) return;
    const value = this.model.getValue();
    if (!value.includes("\n")) return;
    this.view.executeEdits("dext.form.lines", [{ range: this.model.getFullModelRange(), text: value.replaceAll("\n", " ") }]);
  }
}
