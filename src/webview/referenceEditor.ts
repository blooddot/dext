import { Editor, editorOptions, monaco } from "./monacoEnvironment.js";
import type { UiEditor } from "../shared/ui/contracts/uiComposition.js";
import { applyMonacoTheme } from "./monacoTheme.js";
import { ReferenceProjection, referenceDecorations, type ProjectedReference } from "./monacoReferences.js";
import type { ClipboardClient } from "./clipboardClient.js";
import { referenceWorker } from "./monacoTypescript.js";
import { referenceArgument, referenceInsertion, chipOccurrence, type ReferencePlan } from "./referencePlan.js";
import { codeReferencePasteText } from "./codeReferencePaste.js";
import { bindFileDropTarget, droppedFilePaths, fileSelectionDropEffect, findImageItem, findVideoItem, isFileDrag } from "../platform/browser/fileDrop.js";
import { fileReferenceRemovalEdit } from "./fileReferenceDecorations.js";
import { referenceSnapshots, formatOutputSnapshot, inputReferenceProjections, normalizeInputReferenceSource, type ContextReferenceOccurrence } from "../features/workspace/domain/fileReference.js";
import { OUTPUT_SELECTION_TYPE } from "../features/conversations/browser/outputSelection.js";
import type { SourceReplacement } from "./inputInsertion.js";
import type { EditorTokenTheme } from "../shared/contracts/theme.js";

interface PastedAttachment {
  relativePath: string;
  webviewUri: string;
  name: string;
}

export interface ReferenceEditorOptions {
  parent: HTMLElement;
  dropTarget?: HTMLElement;
  clipboard: Pick<ClipboardClient, "read" | "write">;
  resolveDroppedFiles(paths: string[]): Promise<string[]>;
  attach?(file: File): Promise<PastedAttachment>;
  onAttachment?(attachment: PastedAttachment): void;
  onOpenReference?(reference: ContextReferenceOccurrence): void;
  onError(error: unknown): void;
  focusTracker?: ReferenceEditorFocus;
}

/** Remember the destination while Add to Dext moves focus out of the Webview. */
export class ReferenceEditorFocus {
  private active: ReferenceEditor | undefined;

  track(editor: ReferenceEditor): monaco.IDisposable {
    const listener = editor.view.onDidFocusEditorText(() => { this.active = editor; });
    return { dispose: () => {
      listener.dispose();
      if (this.active === editor) this.reset();
    } };
  }

  target(fallback: ReferenceEditor): ReferenceEditor {
    if (!this.active?.element.getClientRects().length) this.reset();
    return this.active ?? fallback;
  }

  reset(): void { this.active = undefined; }
}

export function pasteEventText(event: Pick<ClipboardEvent, "clipboardData">): string | undefined {
  const data = event.clipboardData;
  const type = data && [...data.types].find(type => type.toLowerCase() === "text/plain");
  return type && data ? data.getData(type) : undefined;
}
async function browserClipboardText(): Promise<string | undefined> {
  try { return await navigator.clipboard?.readText(); } catch { return undefined; }
}

/** The model contains atomic tokens. Only decoded source crosses the editor boundary. */
export abstract class ReferenceEditor<Options extends ReferenceEditorOptions = ReferenceEditorOptions> {
  readonly view: monaco.editor.IStandaloneCodeEditor;
  readonly model: monaco.editor.ITextModel;
  readonly projection = new ReferenceProjection();
  protected readonly disposables: monaco.IDisposable[] = [];
  protected destroyed = false;
  protected dropRevision = 0;
  private pasteRevision = 0;
  private readonly decorations: monaco.editor.IEditorDecorationsCollection;
  private draftRevision = 0;
  private transforming = false;
  private pendingReferenceProjection = false;

  protected constructor(protected readonly options: Options, node: UiEditor, settings: Parameters<typeof Editor>[2],
    initial = "", uri?: monaco.Uri) {
    const source = normalizeInputReferenceSource(initial.replace(/\r\n?/g, "\n"));
    this.model = monaco.editor.createModel(this.projection.encode(source), editorOptions(node).language, uri);
    this.model.setEOL(monaco.editor.EndOfLineSequence.LF);
    // VS Code forwards clipboard commands through execCommand, which needs a textarea.
    this.view = Editor(options.parent, node, {
      wrappingIndent: "none", fixedOverflowWidgets: true,
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false, nonBasicASCII: false },
      ...settings, model: this.model
    });
    if (options.focusTracker) this.disposables.push(options.focusTracker.track(this));
    this.decorations = this.view.createDecorationsCollection();
    this.disposables.push(this.view.onDidLayoutChange(() => this.renderReferences()));
    this.disposables.push(this.view.onDidChangeConfiguration(event => {
      if (event.hasChanged(monaco.editor.EditorOption.fontInfo)) this.renderReferences();
    }));
    this.bindModel();
    this.bindStructuredReferences();
    this.bindClipboard();
    this.bindPointer();
    this.disposables.push({ dispose: bindFileDropTarget(options.dropTarget ?? options.parent, {
      dragover: event => this.fileDragOver(event), drop: event => this.fileDrop(event), leave: () => this.setFileDragActive(false)
    }) });
    this.renderReferences();
  }

  get element(): HTMLElement { return this.options.parent; }
  protected abstract sourceChanged(): void;

  private bindModel(): void {
    const composing = this.view.createContextKey<boolean>("dextInputComposing", false);
    // Chat soft wraps can leave Monaco's IME textarea only 1px tall, painting
    // clipped text across the line. It also contains raw reference tokens.
    // Let the editor paint chat/reference text while native IME retains focus.
    this.disposables.push(this.view.onDidCompositionStart(() => {
      composing.set(true);
      this.element.classList.toggle("dext-projected-composition", this.model.getLanguageId() === "plaintext" || this.projection.references(this.model.getValue()).length > 0);
    }));
    this.disposables.push(this.view.onDidCompositionEnd(() => {
      composing.set(false);
      this.element.classList.remove("dext-projected-composition");
      queueMicrotask(() => { if (!this.destroyed && this.pendingReferenceProjection) this.projectTypedReferences(); });
    }));
    this.disposables.push({ dispose: () => this.element.classList.remove("dext-projected-composition") });
    this.disposables.push(this.model.onDidChangeContent(event => {
      if (this.transforming) return;
      this.dropRevision++;
      this.refreshStructuredReferences();
      this.renderReferences();
      this.sourceChanged();
      // Close a manually typed reference only at a separator. Do not rewrite
      // undo/redo events: the original projected edit belongs to native history.
      if (!event.isUndoing && !event.isRedoing && event.changes.some(change => /[\s"')]/.test(change.text))) {
        queueMicrotask(() => { if (!this.destroyed) this.projectTypedReferences(); });
      }
    }));
  }

  private bindStructuredReferences(): void {
    this.disposables.push(this.view.onDidChangeCursorSelection(event => {
      const refs = this.projection.structured;
      if (!refs.length || this.view.inComposition) return;
      let changed = false;
      const selections = [event.selection, ...event.secondarySelections].map((selection, index) => {
        const anchor = this.model.getOffsetAt(selection.getSelectionStart());
        const cursor = this.model.getOffsetAt(selection.getPosition());
        const previous = event.oldSelections?.[index];
        const forward = cursor === anchor ? !previous || this.model.getOffsetAt(previous.getPosition()) <= cursor : cursor > anchor;
        const snap = (offset: number, right: boolean) => {
          const ref = refs.find(item => item.viewFrom < offset && offset < item.viewTo);
          if (!ref) return offset;
          changed = true;
          return right ? ref.viewTo : ref.viewFrom;
        };
        return monaco.Selection.fromPositions(
          this.model.getPositionAt(snap(anchor, cursor === anchor ? forward : !forward)),
          this.model.getPositionAt(snap(cursor, forward)));
      });
      if (changed) this.view.setSelections(selections);
    }));
    this.disposables.push(this.view.onKeyDown(event => {
      const back = event.keyCode === monaco.KeyCode.Backspace;
      if ((!back && event.keyCode !== monaco.KeyCode.Delete) || !this.projection.structured.length) return;
      if (!this.removeStructuredSelection(back)) return;
      event.preventDefault();
      event.stopPropagation();
    }));
  }

  private removeStructuredSelection(back?: boolean): boolean {
    const refs: ProjectedReference[] = [];
    for (const selection of this.view.getSelections() ?? []) {
      const from = this.model.getOffsetAt(selection.getStartPosition());
      const to = this.model.getOffsetAt(selection.getEndPosition());
      const ref = this.projection.structured.find(item => selection.isEmpty()
        ? back !== undefined && (back ? item.viewTo : item.viewFrom) === from
        : item.viewFrom === from && item.viewTo === to);
      if (!ref) return false;
      refs.push(ref);
    }
    if (!refs.length) return false;
    this.removeStructured(refs);
    return true;
  }

  private removeStructured(refs: ProjectedReference[]): void {
    const view = this.model.getValue();
    const spans = refs.flatMap(({ viewFrom: from, viewTo: to, comma }) => {
      if (comma === undefined) return [{ from, to }];
      // Keep intervening comments and newlines. Only remove horizontal padding.
      const end = comma + 1 + (/^[ \t]*/.exec(view.slice(comma + 1))?.[0].length ?? 0);
      return [{ from, to }, { from: comma, to: end }];
    }).sort((a, b) => a.from - b.from);
    const ranges: monaco.Range[] = [];
    for (const { from, to } of spans) {
      const range = monaco.Range.fromPositions(this.model.getPositionAt(from), this.model.getPositionAt(to));
      const last = ranges.at(-1);
      if (last && monaco.Range.areIntersectingOrTouching(last, range)) ranges[ranges.length - 1] = last.plusRange(range);
      else ranges.push(range);
    }
    this.view.pushUndoStop();
    this.view.executeEdits("dext.removeReference", ranges.map(range => ({ range, text: "" })));
    this.view.pushUndoStop();
  }

  protected refreshStructuredReferences(): void {
    this.projection.structured = [];
    const view = this.model.getValue();
    if (this.model.getLanguageId() !== "typescript" || !/\.(?:file|dir|selection|activeFile|symbol|snapshot|attachment)\s*\(/.test(view)) return;
    const version = this.model.getVersionId();
    const uri = this.model.uri;
    void referenceWorker(uri).then(worker => worker.referenceChips(uri.toString())).then(chips => {
      if (this.destroyed || this.model.getVersionId() !== version || this.model.getLanguageId() !== "typescript") return;
      this.projection.structured = chips.flatMap(chip => {
        const sourceFrom = this.projection.toSource(view, chip.start);
        const sourceTo = this.projection.toSource(view, chip.end);
        const expression = this.projection.decode(view.slice(chip.start, chip.end));
        const reference = chipOccurrence(chip, expression);
        if (!reference || expression.length !== chip.end - chip.start) return [];
        return [{ viewFrom: chip.start, viewTo: chip.end, sourceFrom, sourceTo,
          ...(chip.comma === undefined ? {} : { comma: chip.comma }),
          reference: { ...reference, start: sourceFrom, end: sourceTo } }];
      });
      this.renderReferences();
    }).catch(() => { /* Keep ordinary editable TypeScript if the worker is unavailable. */ });
  }

  private bindClipboard(): void {
    const listeners = new AbortController();
    const capture = { capture: true, signal: listeners.signal };
    this.disposables.push({ dispose: () => listeners.abort() });
    const copy = (event: ClipboardEvent): boolean => {
      if (!this.view.hasTextFocus()) return false;
      event.preventDefault(); event.stopImmediatePropagation();
      const text = this.selectedSource();
      if (text) { event.clipboardData?.setData("text/plain", text); void this.options.clipboard.write(text); }
      return true;
    };
    const cut = (event: ClipboardEvent) => { if (copy(event) && !this.removeStructuredSelection()) this.view.trigger("keyboard", "cut", {}); };
    this.element.addEventListener("copy", copy, capture);
    this.element.addEventListener("cut", cut, capture);
    this.disposables.push(this.view.onDidBlurEditorText(() => { this.pasteRevision++; }));
    this.element.addEventListener("paste", event => {
      if (event.defaultPrevented || !this.view.hasTextFocus()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const text = pasteEventText(event);
      if (text?.trim() && event.clipboardData?.getData(OUTPUT_SELECTION_TYPE) === "1") {
        this.insertOutputSelection(text);
        return;
      }
      const item = findVideoItem(event.clipboardData) ?? findImageItem(event.clipboardData);
      if (item && this.options.attach) {
        const file = item.getAsFile();
        if (!file) { this.options.onError(new Error("Could not read the attachment from the clipboard.")); return; }
        void this.pasteAttachment(file);
      } else void this.paste(text);
    }, capture);
    // Claim the shortcut before Monaco or the browser also dispatches a rich paste.
    this.element.addEventListener("keydown", event => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.key.toLowerCase() !== "v" || !this.view.hasTextFocus() || this.view.inComposition) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void this.paste(undefined, true);
    }, capture);
  }

  private async pasteAttachment(file: File): Promise<void> {
    // Keep the originating editor even if focus moves during the host write.
    // Replacing a draft or closing a field invalidates outstanding uploads.
    const revision = this.draftRevision;
    try {
      const image = await this.options.attach?.(file);
      if (!image || this.destroyed || revision !== this.draftRevision) return;
      this.options.onAttachment?.(image);
      this.insertFileReferences(["@" + image.relativePath], undefined, false);
    } catch (error) {
      if (!this.destroyed && revision === this.draftRevision) this.options.onError(error);
    }
  }

  private bindPointer(): void {
    const listeners = new AbortController();
    const capture = { capture: true, signal: listeners.signal };
    this.disposables.push({ dispose: () => listeners.abort() });
    let pointerStart: { x: number; y: number; index: number; close: boolean } | undefined;
    const pointerDown = (event: MouseEvent) => {
      const doc = this.element.ownerDocument;
      // Electron can leave the textarea active inside an unfocused Webview
      // after an IME handoff. Re-enter the frame on the user's next press.
      if (event.button === 0 && !doc.hasFocus()) doc.defaultView?.focus();
      const chip = event.target instanceof Element ? event.target.closest('.dext-ref-chip') : null;
      const index = chip?.className.match(/ref-open-(\d+)/)?.[1]; pointerStart = undefined;
      if (index === undefined || !chip?.firstChild) return;
      const range = document.createRange(), close = chip.textContent.lastIndexOf('×');
      range.setStart(chip.firstChild, close); range.setEnd(chip.firstChild, close + 1);
      const box = range.getBoundingClientRect();
      pointerStart = { x: event.clientX, y: event.clientY, index: Number(index), close: event.clientX >= box.left - 3 && event.clientX <= box.right + 3 };
    };
    const pointer = (event: MouseEvent) => {
      if (pointerStart && Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) < 4) this.referencePointer(event, pointerStart.index, pointerStart.close);
      pointerStart = undefined;
    };
    this.element.addEventListener("mousedown", pointerDown, capture);
    this.element.addEventListener("click", event => {
      if (event.button !== 0 || this.view.hasTextFocus() || !(event.target instanceof Element)) return;
      if (event.target === this.element || event.target.closest(".margin, .decorationsOverviewRuler")) this.focus();
    }, { signal: listeners.signal });
    this.element.addEventListener("mouseup", pointer, capture);
  }

  get source(): string { return this.projection.serialize(this.model.getValue()); }
  /** Edit offsets refer to the exact model text before output separators are added. */
  protected get editSource(): string { return this.projection.decode(this.model.getValue()); }
  private sourceRange(from: number, to: number): monaco.Range {
    const text = this.model.getValue();
    return monaco.Range.fromPositions(this.model.getPositionAt(this.projection.toView(text, from)), this.model.getPositionAt(this.projection.toView(text, to, "right")));
  }
  protected selection() {
    const value = this.model.getValue(), selected = this.view.getSelection()!;
    return {
      from: this.projection.toSource(value, this.model.getOffsetAt(selected.getStartPosition())),
      to: this.projection.toSource(value, this.model.getOffsetAt(selected.getEndPosition()))
    };
  }
  focus(): void { this.view.focus(); }

  protected resetSource(value: string, cursor = value.length): void {
    this.dropRevision++;
    this.draftRevision++;
    this.pendingReferenceProjection = false;
    const source = normalizeInputReferenceSource(value.replace(/\r\n?/g, "\n"));
    // setValue establishes a new draft boundary and clears another conversation's undo stack.
    this.projection.reset(); this.model.setValue(this.projection.encode(source)); this.model.setEOL(monaco.editor.EndOfLineSequence.LF);
    this.view.setPosition(this.model.getPositionAt(this.projection.toView(this.model.getValue(), Math.min(cursor, source.length), "right")));
    this.renderReferences();
  }
  protected edit(from: number, to: number, text: string, cursor = text.length, focus = true): void {
    const projected = this.projection.encode(normalizeInputReferenceSource(text.replace(/\r\n?/g, "\n")));
    const range = this.sourceRange(from, to);
    this.view.pushUndoStop();
    this.view.executeEdits("dext", [{ range, text: projected }]);
    const position = this.model.getPositionAt(this.projection.toView(this.model.getValue(), from + cursor, "right"));
    this.view.setPosition(position); this.view.revealPositionInCenterIfOutsideViewport(position); this.view.pushUndoStop();
    if (focus) this.focus();
  }

  protected abstract referenceEdit(from: number, to: number, expressions: readonly string[]): SourceReplacement;

  insertOutputSelection(text: string): void {
    if (this.model.getLanguageId() === "typescript" && this.editSource.trim()) {
      this.insertFileReferences([formatOutputSnapshot(text)]);
      return;
    }
    // A Markdown fence would break TypeScript in Code mode.
    this.replaceSelections(this.model.getLanguageId() === "plaintext" ? formatOutputSnapshot(text) : text);
    this.focus();
  }

  insertReview(text: string): void {
    if (this.model.getLanguageId() === "typescript") {
      const snapshots = referenceSnapshots(text);
      this.insertFileReferences(snapshots.length ? snapshots.map((entry, index) =>
        text.slice(entry.start, snapshots[index + 1]?.start)) : [text]);
      return;
    }
    const { from, to } = this.selection();
    const source = this.editSource;
    const prefix = from && source[from - 1] !== "\n" ? "\n" : "";
    const suffix = to < source.length && source[to] !== "\n" ? "\n" : "";
    this.edit(from, to, prefix + text + suffix, prefix.length + text.length);
  }

  /** One undo unit for both the import and the expression. A late worker answer
   * must not edit a different draft, caret position or language. */
  private async insertTyped(expressions: readonly string[], from: number, to: number, focus: boolean, paste?: number): Promise<void> {
    const revision = this.dropRevision;
    const selection = JSON.stringify(this.view.getSelections());
    const uri = this.model.uri;
    const range = this.sourceRange(from, to);
    const start = this.model.getOffsetAt(range.getStartPosition());
    const end = this.model.getOffsetAt(range.getEndPosition());
    let plan: ReferencePlan = {};
    try {
      const worker = await referenceWorker(uri);
      plan = await worker.referencePlan(uri.toString(), start, end, expressions.map(item => referenceArgument(item)?.method ?? "file"));
    } catch {
      // Without language services only insert a literal, never invent a binding.
    }
    if (this.destroyed || revision !== this.dropRevision || JSON.stringify(this.view.getSelections()) !== selection
      || (paste !== undefined && (paste !== this.pasteRevision || !this.view.hasTextFocus()))) return;
    if (plan.payload && expressions.length === 1) {
      expressions = [expressions[0]!.replace(/^@/, "").replace(/\/$/, "")];
    }
    const text = referenceInsertion(plan, expressions);
    const edits = [{ range, text: this.projection.encode(text) }];
    if (plan.header) edits.unshift({ range: new monaco.Range(1, 1, 1, 1), text: plan.header });
    this.view.pushUndoStop();
    this.view.executeEdits("dext.reference", edits);
    this.view.setPosition(this.model.getPositionAt(start + edits.reduce((total, edit) => total + edit.text.length, 0)));
    this.view.pushUndoStop();
    if (focus) this.focus();
  }

  insertFileReferences(expressions: readonly string[], position?: number, focus = true): void {
    if (this.destroyed || !expressions.length) return;
    const { from, to } = position === undefined ? this.selection() : { from: position, to: position };
    if (this.model.getLanguageId() === "typescript" && (this.editSource.trim() || expressions[0]?.startsWith("```"))) {
      void this.insertTyped(expressions, from, to, focus).catch((error: unknown) => this.options.onError(error));
      return;
    }
    const edit = this.referenceEdit(from, to, expressions);
    this.edit(edit.from, edit.to, edit.text, edit.cursorOffset, focus);
  }

  removeFileReference(payload: string): void {
    const chip = this.projection.references(this.model.getValue()).find(ref => ref.reference.payload === payload);
    if (chip?.comma !== undefined) return this.removeStructured([chip]);
    const source = this.editSource;
    const ref = chip
      ? { reference: chip.reference, interpolationStart: chip.sourceFrom, interpolationEnd: chip.sourceTo }
      : inputReferenceProjections(source).find(ref => ref.reference.payload === payload);
    if (!ref) return;
    const edit = fileReferenceRemovalEdit(source, ref);
    this.edit(edit.from, edit.to, edit.insert);
  }
  protected renderReferences(): void {
    const font = this.view.getOption(monaco.editor.EditorOption.fontInfo) as { typicalHalfwidthCharacterWidth: number };
    const columns = Math.max(4, Math.floor(this.view.getLayoutInfo().contentWidth / font.typicalHalfwidthCharacterWidth) - 6);
    this.decorations.set(referenceDecorations(this.projection, this.model, columns));
  }
  private projectTypedReferences(): void {
    if (this.view.inComposition) { this.pendingReferenceProjection = true; return; }
    this.pendingReferenceProjection = false;
    const value = this.model.getValue();
    const edits = inputReferenceProjections(value).map(ref => ({ range: monaco.Range.fromPositions(this.model.getPositionAt(ref.interpolationStart), this.model.getPositionAt(ref.interpolationEnd)), text: this.projection.encode(ref.reference.expression) }));
    if (!edits.length) return;
    this.transforming = true;
    try { this.view.executeEdits("dext.references", edits); }
    finally { this.transforming = false; }
    this.refreshStructuredReferences();
    this.renderReferences();
  }
  private referencePointer(event: MouseEvent, index: number, close: boolean): void {
    const ref = this.projection.references(this.model.getValue())[index]; if (!ref) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (close) {
      if (ref.comma !== undefined) return this.removeStructured([ref]);
      const edit = fileReferenceRemovalEdit(this.editSource, { reference: ref.reference, interpolationStart: ref.sourceFrom, interpolationEnd: ref.sourceTo });
      this.edit(edit.from, edit.to, edit.insert);
    } else this.options.onOpenReference?.(ref.reference);
  }
  private selectedSource(): string {
    const selections = [...(this.view.getSelections() ?? [])].sort((left, right) => monaco.Range.compareRangesUsingStarts(left, right));
    const values: string[] = [];
    let previousLine = 0;
    for (const selection of selections) {
      if (!selection.isEmpty()) values.push(this.projection.serialize(this.model.getValueInRange(selection)));
      else if (this.view.getOption(monaco.editor.EditorOption.emptySelectionClipboard) && selection.startLineNumber !== previousLine) {
        values.push(this.projection.serialize(this.model.getLineContent(selection.startLineNumber)) + "\n");
      }
      previousLine = selection.startLineNumber;
    }
    return values.join("\n");
  }
  private replaceSelections(text: string): void {
    this.view.pushUndoStop();
    this.view.executeEdits("dext.paste", (this.view.getSelections() ?? []).map(range => ({ range, text: this.projection.encode(text.replace(/\r\n?/g, "\n")) })));
    this.view.pushUndoStop();
  }
  private async paste(eventText?: string, raw = false): Promise<void> {
    const source = this.editSource, revision = this.dropRevision, selection = this.selection();
    const paste = ++this.pasteRevision;
    const selections = JSON.stringify(this.view.getSelections());
    let text = eventText;
    try {
      const result = await this.options.clipboard.read(raw ? "text" : "code");
      if (!raw && result && this.model.getLanguageId() === "typescript" && source.trim() && this.view.getSelections()?.length === 1) {
        const refs = result.fileReferences?.length ? result.fileReferences : result.codeReference ? [result.codeReference] : [];
        if (refs.length) {
          if (this.destroyed || revision !== this.dropRevision || paste !== this.pasteRevision || JSON.stringify(this.view.getSelections()) !== selections) return;
          await this.insertTyped(refs.map(ref => ref.expression), selection.from, selection.to, false, paste)
            .catch((error: unknown) => this.options.onError(error));
          return;
        }
      }
      text = !raw && result && (result.codeReference || result.fileReferences?.length)
        ? codeReferencePasteText(source, selection.from, selection.to, result)
        : eventText || result?.text || await browserClipboardText();
    } catch (error) {
      if (!this.destroyed) this.options.onError(error);
    }
    if (this.destroyed || paste !== this.pasteRevision || !this.view.hasTextFocus()
      || revision !== this.dropRevision || JSON.stringify(this.view.getSelections()) !== selections) return;
    if (text) this.replaceSelections(text);
  }
  private setFileDragActive(active: boolean): void { this.options.parent.classList.toggle("file-drop-active", active); }
  private fileDragOver(event: DragEvent): boolean {
    const active = isFileDrag(event);
    this.setFileDragActive(active);
    if (!active) return false;
    event.preventDefault();
    event.dataTransfer!.dropEffect = fileSelectionDropEffect(event.dataTransfer!.effectAllowed);
    return true;
  }
  private fileDrop(event: DragEvent): boolean {
    this.setFileDragActive(false); if (!isFileDrag(event)) return false;
    const paths = droppedFilePaths(event.dataTransfer);
    if (!paths.length) {
      if (![...event.dataTransfer!.types].some(type => type.toLowerCase() === "files")) return false;
      event.preventDefault(); event.stopPropagation(); this.options.onError(new Error("The dropped files did not include paths. Hold Shift and drag files from the VS Code Explorer into the input.")); return true;
    }
    event.preventDefault(); event.stopPropagation();
    const hit = this.view.getTargetAtClientPoint(event.clientX, event.clientY)?.position ?? this.view.getPosition()!;
    const position = this.projection.toSource(this.model.getValue(), this.model.getOffsetAt(hit)), revision = this.dropRevision;
    void this.options.resolveDroppedFiles(paths).then(expressions => { if (!this.destroyed && revision === this.dropRevision && expressions.length) this.insertFileReferences(expressions, position); })
      .catch((error: unknown) => { if (!this.destroyed && revision === this.dropRevision) this.options.onError(error); });
    return true;
  }

  applyTheme(theme?: EditorTokenTheme): void {
    applyMonacoTheme(this.view, theme);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.dropRevision++;
    for (const item of this.disposables) item.dispose();
    this.view.dispose();
    this.model.dispose();
  }
}
