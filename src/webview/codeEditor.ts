import { monaco, initializeMonacoWorkers } from "./monacoEnvironment.js";
import { DEXT_COMPOSER_SCHEME, installDextTypescript } from "./monacoTypescript.js";
import { fileReferenceInsertion } from "./inputInsertion.js";
import { ReferenceEditor, type ReferenceEditorOptions } from "./referenceEditor.js";
import type { FileSearchClient } from "../features/workspace/browser/fileSearchClient.js";
import type { ContextReferenceOccurrence } from "../features/workspace/domain/fileReference.js";

export interface CodeEditorOptions extends ReferenceEditorOptions {
  workerUri?: string;
  initialMode?: ComposerEditorMode;
  /** Legacy language channel. The TypeScript worker owns completion,
   * hover, signature help and diagnostics now, so the editor never calls it;
   * the host may still pass it while the removed language stack is cleaned up. */
  broker?: unknown;
  files: FileSearchClient;
  onRun(): void;
  onOpenReference(reference: ContextReferenceOccurrence): void;
  onDiagnosticsChanged(counts: { errors: number; warnings: number }): void;
  onInputKindChanged(kind: "empty" | "workflow" | "invalid"): void;
  onSourceChanged?(): void;
  /** Asks the extension for the generated `dext` declaration and the workspace's API
   * modules. The host also pushes them; asking means a Webview that missed that
   * message — or was created before it — still gets a working editor. */
  requestComposerTypes?(): void;
  /** What the editor ended up with, so the host can say so in its Output channel. */
  reportComposerTypes?(counts: { builtins: number; modules: number; nodeTypesVersion?: number }): void;
}
let nextModel = 0;
type ComposerEditorMode = "chat" | "code";

/** Adds language services and submission commands to the shared editor. */
export class DextCodeEditor extends ReferenceEditor<CodeEditorOptions> {
  private readonly chatEnter: monaco.editor.IContextKey<boolean>;
  private languageEnabled = true;
  private readonly workerUri: string | undefined;
  private typesInstalled = false;
  private submitOnEnter = true;
  private diagnosticsTimer?: ReturnType<typeof setTimeout>;
  /**
   * The Composer's TypeScript support never arrived.
   *
   * Every other way of saying this is invisible: a missing declaration means no
   * completion, no API modules and no diagnostic that anything is wrong. The marker
   * says what to do, and `onTypesApplied` removes it as soon as the types do arrive.
   */
  private reportMissingTypes(): void {
    if (this.destroyed) return;
    // Across the whole buffer: a zero-width marker is invisible, and an invisible signal
    // is the failure this exists to prevent.
    monaco.editor.setModelMarkers(this.model, "dext-types", [{
      severity: monaco.MarkerSeverity.Warning,
      message: "Dext's TypeScript types did not load in this window, so this editor cannot complete the Dext APIs. Run \"Developer: Reload Window\" — the input is running an older Webview bundle than the extension.",
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: Math.max(1, this.model.getLineCount()),
      endColumn: this.model.getLineMaxColumn(Math.max(1, this.model.getLineCount()))
    }]);
  }

  constructor(options: CodeEditorOptions) {
    const uri = options.workerUri ?? document.querySelector<HTMLMetaElement>('meta[name="dext-editor-worker"]')?.content;
    const workers = uri ? initializeMonacoWorkers(uri) : undefined;
    super(options, {
      language: options.initialMode === "chat" ? "plaintext" : "typescript", ariaLabel: "Dext input", lineHeight: 24, wordWrap: "off",
      wordWrapBreakAfterCharacters: " \t", wordWrapBreakBeforeCharacters: "", wordBreak: "keepAll",
      lineNumbersMinChars: 3, padding: { top: 8, bottom: 8 },
      find: { addExtraSpaceOnTop: false },
      quickSuggestions: { other: true, strings: true, comments: false },
      parameterHints: { enabled: true }, hover: { delay: 300 }, renderValidationDecorations: "on"
    }, "", monaco.Uri.parse(`${DEXT_COMPOSER_SCHEME}:/composer-${++nextModel}.ts`));
    if (workers) this.disposables.push(workers);
    this.workerUri = uri;
    // Starts at the composer height and grows with the draft; CSS holds the floor
    // and the cap, so a long draft scrolls instead of eating the conversation.
    this.disposables.push(this.view.onDidContentSizeChange(event => this.sizeToContent(event.contentHeight)));
    this.sizeToContent(this.view.getContentHeight());
    // Monaco's suggest widget otherwise consumes the first Escape while
    // parameter help remains open. Dismiss both through their native commands;
    // leave the event available for snippet/find cancellation as well.
    this.disposables.push(this.view.onKeyDown(event => { if (event.keyCode === monaco.KeyCode.Escape) this.dismissAssistance(); }));
    this.chatEnter = this.view.createContextKey<boolean>("dextChatEnter", false);
    // The TypeScript worker publishes diagnostics as markers on the model.
    this.disposables.push(monaco.editor.onDidChangeMarkers((resources) => {
      if (resources.some((resource) => resource.toString() === this.model.uri.toString())) this.scheduleDiagnostics();
    }));
    const action = (id: string, keys: number[], run: () => void, precondition = "editorTextFocus") => this.disposables.push(this.view.addAction({ id, label: id, keybindings: keys, precondition, run }));
    action("dext.run", [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter], () => options.onRun(), "editorTextFocus && !dextInputComposing");
    action("dext.send", [monaco.KeyCode.Enter], () => options.onRun(), "editorTextFocus && dextChatEnter && !suggestWidgetVisible && !inSnippetMode && !dextInputComposing");
    // lineBreakInsert deliberately leaves the cursor before the new line.
    // Native typing advances every cursor and retains indentation/undo behavior.
    action("dext.newline", [monaco.KeyMod.Shift | monaco.KeyCode.Enter], () => this.view.trigger("keyboard", "type", { text: "\n" }), "editorTextFocus && !dextInputComposing");
    action("dext.suggest", [monaco.KeyMod.Alt | monaco.KeyCode.Slash], () => this.triggerSuggest());
    action("dext.openReference", [monaco.KeyMod.Alt | monaco.KeyCode.Enter], () => {
      const offset = this.model.getOffsetAt(this.view.getPosition()!);
      const ref = this.projection.references(this.model.getValue()).find(ref => ref.viewFrom === offset || ref.viewTo === offset);
      if (ref) options.onOpenReference(ref.reference);
    });
    const themeObserver = new MutationObserver(() => this.applyTheme());
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
    this.disposables.push({ dispose: () => themeObserver.disconnect() });
    this.setMode(options.initialMode ?? "code");
    this.scheduleDiagnostics();
  }

  private installTypes(): void {
    if (this.typesInstalled) return;
    this.typesInstalled = true;
    this.disposables.push(installDextTypescript({
      ...(this.workerUri ? { workerUri: this.workerUri } : {}),
      ...(this.options.requestComposerTypes
        ? { requestTypes: (): void => { this.options.requestComposerTypes?.(); } }
        : {}),
      onTypesApplied: (counts) => {
        monaco.editor.setModelMarkers(this.model, "dext-types", []);
        this.options.reportComposerTypes?.(counts);
      },
      onTypesMissing: () => { this.reportMissingTypes(); }
    }));
  }

  protected referenceEdit(from: number, to: number, expressions: readonly string[]) {
    return fileReferenceInsertion(this.editSource, from, to, expressions);
  }

  protected sourceChanged(): void {
    this.options.onSourceChanged?.();
    this.scheduleDiagnostics();
  }

  setSubmitOnEnter(enabled: boolean): void { this.submitOnEnter = enabled; this.chatEnter.set(!this.languageEnabled && enabled); }
  setPlaceholder(text: string): void { this.view.updateOptions({ placeholder: text }); }
  /** The rendered height includes this box's own borders; Monaco's does not. */
  private sizeToContent(height: number): void {
    if (!(height > 0)) return;
    const next = `${height + 2}px`;
    if (this.options.parent.style.height !== next) this.options.parent.style.height = next;
  }
  setValue(value: string, cursor = value.length): void {
    this.dismissAssistance();
    this.restoreDraft(value, cursor);
    this.focus();
  }
  restoreDraft(value: string, cursor = value.length): void {
    this.resetSource(value, cursor);
    this.scheduleDiagnostics();
  }
  /** Appends a block of text at the caret. `executeEdits` keeps the undo stack, so
   * a user who does not want the annotations can press Ctrl+Z. */
  insertText(text: string): void {
    const source = this.editSource, selection = this.selection();
    const prefix = source.slice(0, selection.from).trim() ? "\n\n" : "";
    const suffix = source.slice(selection.to).trim() ? "\n\n" : "\n";
    this.edit(selection.from, selection.to, `${prefix}${text}${suffix}`, prefix.length + text.length);
  }
  /** Updates an earlier `insertText` block in place; re-annotating an image should
   * not stack a second copy. Falls back to inserting when the user edited it away. */
  replaceText(previous: string, text: string): void {
    const index = this.editSource.indexOf(previous);
    if (index < 0) { this.insertText(text); return; }
    this.edit(index, index + previous.length, text, text.length);
  }
  triggerSuggest(): void { if (this.view.hasTextFocus()) this.view.trigger("dext", "editor.action.triggerSuggest", {}); }
  triggerParameterHints(): void { if (this.view.hasTextFocus() && this.languageEnabled) this.view.trigger("dext", "editor.action.triggerParameterHints", {}); }
  private dismissAssistance(): void { for (const action of ["hideSuggestWidget", "closeParameterHints", "editor.action.hideHover"]) this.view.trigger("dext", action, {}); }
  setMode(mode: ComposerEditorMode): void {
    const enabled = mode === "code";
    if (enabled) this.installTypes();
    const language = enabled ? "typescript" : "plaintext";
    // The mode is also what gives the model its language, and a mode that has not
    // switched yet must not be remembered as switched: the badge is local, so the
    // editor can show "Code" over a plain-text model and complete nothing at all.
    if (enabled === this.languageEnabled && this.model.getLanguageId() === language) return;
    this.dropRevision++; this.dismissAssistance(); this.languageEnabled = enabled;
    monaco.editor.setModelLanguage(this.model, language);
    // Chat modes are plain text and use the compact Cursor-like surface;
    // Code keeps the full editor gutter and language affordances.
    this.view.updateOptions({
      wordWrap: enabled ? "off" : "on",
      lineNumbers: enabled ? "on" : "off",
      lineDecorationsWidth: 10,
      parameterHints: { enabled },
      renderValidationDecorations: enabled ? "on" : "off"
    });
    this.chatEnter.set(!enabled && this.submitOnEnter); this.scheduleDiagnostics();
  }
  refreshLanguageState(): void { this.dropRevision++; this.scheduleDiagnostics(); }
  private scheduleDiagnostics(): void { if (this.diagnosticsTimer) clearTimeout(this.diagnosticsTimer); this.diagnosticsTimer = setTimeout(() => { this.publishDiagnostics(); }, 120); }
  /** Diagnostics come from the TypeScript worker as markers on the model, so
   * they are read back from Monaco instead of the removed language service. */
  private publishDiagnostics(): void {
    if (this.destroyed) return;
    const markers = monaco.editor.getModelMarkers({ resource: this.model.uri });
    this.options.onDiagnosticsChanged({
      errors: markers.filter(marker => marker.severity === monaco.MarkerSeverity.Error).length,
      warnings: markers.filter(marker => marker.severity === monaco.MarkerSeverity.Warning).length
    });
    this.options.onInputKindChanged(this.source.trim() ? "workflow" : "empty");
  }
  goToFirstDiagnostic(): boolean {
    const marker = monaco.editor.getModelMarkers({ resource: this.model.uri })[0]; if (!marker) return false;
    this.view.setSelection(marker); this.view.revealRangeInCenterIfOutsideViewport(marker); this.focus(); return true;
  }
  override destroy(): void {
    if (this.diagnosticsTimer) clearTimeout(this.diagnosticsTimer);
    super.destroy();
  }
}
