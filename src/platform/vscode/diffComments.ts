import { randomUUID } from "node:crypto";
import type { OperationItem } from "../../shared/contracts/operationResults.js";
import * as vscode from "vscode";
import { formatReviewSnapshot } from "../../features/workspace/domain/fileReference.js";
import { hoverDocument, type SelectionTarget } from "./attachments.js";
import type { DiffFile } from "./multiFileDiff.js";

interface ReviewLocation {
  path: string;
  side: "before" | "after";
  turn?: string;
}

interface ReviewNote extends ReviewLocation {
  id: string;
  resolved?: boolean;
  lines: string;
  snapshot: string;
  text: string;
  addedText?: string;
}

/** Match the actual diff pair, since a live file can belong to several turns. */
export function activeDiff(uri: vscode.Uri): vscode.TabInputTextDiff | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  const pairs: unknown[] = input && typeof input === "object" && "textDiffs" in input && Array.isArray(input.textDiffs)
    ? input.textDiffs : [input];
  return pairs.find((pair): pair is vscode.TabInputTextDiff => pair instanceof vscode.TabInputTextDiff
    && (uri.toString() === pair.original.toString() || uri.toString() === pair.modified.toString()));
}

/** Keep the selected text with each comment: the live file may have changed
 * by the time the user adds a batch of notes to the composer. */
function reviewText(notes: readonly ReviewNote[]): string {
  return notes.map(note => note.snapshot + " " + note.text).join("\n");
}

export class DiffComments implements vscode.Disposable {
  private readonly controller = vscode.comments.createCommentController("dext.review", "Dext");
  private readonly notes = new Map<vscode.CommentThread, ReviewNote>();
  private readonly inserting = new Set<vscode.CommentThread>();
  private readonly locations = new Map<string, { path: string; turn: string }>();

  remember(turn: string, files: readonly DiffFile[]): void {
    for (const file of files) {
      const key = file.before.toString() + "\n" + file.after.toString();
      this.locations.delete(key);
      this.locations.set(key, { path: file.path, turn });
    }
    while (this.locations.size > 1000) this.locations.delete(this.locations.keys().next().value!);
  }

  private location(uri: vscode.Uri): ReviewLocation {
    const pair = activeDiff(uri);
    if (!pair) throw new Error("Open a Dext or Git diff and select a line.");
    const before = pair.original.toString();
    const location = this.locations.get(before + "\n" + pair.modified.toString());
    return {
      ...location,
      path: location?.path ?? vscode.workspace.asRelativePath(pair.modified),
      side: before === uri.toString() ? "before" : "after"
    };
  }

  add(captured?: SelectionTarget): void {
    // A multi-diff may activate a different file or side when the hover is clicked.
    const editor = captured ? undefined : vscode.window.activeTextEditor;
    const document = captured ? hoverDocument(captured.uri) : editor?.document;
    if (captured && document?.version !== captured.version) {
      throw new Error("The document changed. Select the lines again.");
    }
    const selection = captured?.range ?? editor?.selection;
    if (!document || !selection) throw new Error("Select a line in a diff editor.");
    const target = this.location(document.uri);
    const start = selection.start.line;
    const end = selection.end.character === 0 && selection.end.line > start ? selection.end.line - 1 : selection.end.line;
    const range = new vscode.Range(document.lineAt(start).range.start, document.lineAt(end).range.end);
    const lines = start === end ? String(start + 1) : (start + 1) + "-" + (end + 1);
    const snapshot = formatReviewSnapshot(target.path, range, target.side, document.getText(range), target.turn);
    if (captured) void vscode.commands.executeCommand("editor.action.hideHover").then(undefined, () => undefined);
    const thread = this.controller.createCommentThread(document.uri, range, []);
    thread.canReply = false;
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    this.notes.set(thread, { ...target, id: randomUUID(), lines, snapshot, text: "" });
    this.edit(thread);
  }

  edit(thread: vscode.CommentThread): void {
    const note = this.notes.get(thread);
    if (!note || this.inserting.has(thread)) return;
    thread.contextValue = "dextDraft";
    thread.label = "Dext review · " + note.path + ":" + note.lines;
    thread.comments = [{ body: note.text, mode: vscode.CommentMode.Editing, contextValue: "dextDraft", author: { name: "You" } }];
    this.updateCount();
  }

  /** VS Code supplies the edited Comment with its body already replaced, even
   * for Cancel. Keep the saved text separate until the user accepts the edit. */
  finish(comment: vscode.Comment, save: boolean): vscode.CommentThread | undefined {
    const thread = [...this.notes.keys()].find(item => item.comments[0] === comment);
    if (!thread || comment.mode !== vscode.CommentMode.Editing) return;
    const note = this.notes.get(thread)!;
    const text = save && typeof comment.body === "string" ? comment.body.trim() : "";
    if (text && text !== note.text) {
      note.text = text;
      note.id = randomUUID();
      note.resolved = false;
    }
    if (!note.text) {
      this.remove(thread);
      return;
    }
    thread.contextValue = "dextReview";
    thread.comments = [{ body: note.text, mode: vscode.CommentMode.Preview, author: { name: "You" } }];
    this.updateCount();
    return text ? thread : undefined;
  }

  private pending(): vscode.CommentThread[] {
    const pending = [];
    for (const [thread, note] of this.notes) {
      if (thread.contextValue === "dextReview" && !note.resolved && note.text !== note.addedText) pending.push(thread);
    }
    return pending;
  }

  snapshots(): OperationItem<"ReviewItem">[] {
    return this.pending().filter(thread => !this.inserting.has(thread)).map(thread => {
      const { id, path, lines, side, snapshot, text } = this.notes.get(thread)!;
      return { id, path, lines, side, snapshot, text };
    });
  }

  resolve(ids: readonly string[]): string[] {
    const done: string[] = [];
    for (const thread of this.pending()) {
      const note = this.notes.get(thread)!;
      if (!this.inserting.has(thread) && ids.includes(note.id)) {
        note.resolved = true;
        done.push(note.id);
      }
    }
    this.updateCount();
    return done;
  }

  private updateCount(): void {
    const pending = this.pending();
    for (const [thread, note] of this.notes) {
      if (thread.contextValue !== "dextReview") continue;
      thread.label = note.resolved ? "Dext review · Applied" : note.text === note.addedText
        ? "Dext review · Added to Input"
        : "Dext review · " + pending.length + " pending";
    }
    void vscode.commands.executeCommand("setContext", "dext.hasReviewComments", pending.length > 0);
  }

  remove(thread: vscode.CommentThread): void {
    if (this.notes.delete(thread)) thread.dispose();
    this.updateCount();
  }

  async insert(target: vscode.CommentThread | vscode.Comment, insert: (text: string) => Promise<void>): Promise<void> {
    const thread = "body" in target ? this.finish(target, true) : target;
    if (thread) await this.insertNotes([thread], insert);
  }

  async collect(insert: (text: string) => Promise<void>): Promise<void> {
    const pending = this.pending().filter(thread => !this.inserting.has(thread));
    if (pending.length < 2) return this.insertNotes(pending, insert);
    const selected = await vscode.window.showQuickPick(pending.map(thread => {
      const note = this.notes.get(thread)!;
      return { label: note.path + ":" + note.lines + " (" + note.side + ")", description: note.text, thread, picked: true };
    }), { canPickMany: true, title: "Choose review comments for Dext Input", matchOnDescription: true });
    if (selected) {
      const current = new Set(this.pending());
      await this.insertNotes(selected.map(item => item.thread).filter(thread => current.has(thread)), insert);
    }
  }

  private async insertNotes(threads: vscode.CommentThread[], insert: (text: string) => Promise<void>): Promise<void> {
    const selected = threads.filter(thread => this.notes.has(thread)
      && thread.contextValue === "dextReview" && !this.inserting.has(thread));
    if (!selected.length) return;
    for (const thread of selected) this.inserting.add(thread);
    try {
      // Input gets a snapshot. Keep the inline threads available for follow-up.
      const notes = selected.map(thread => this.notes.get(thread)!);
      await insert(reviewText(notes));
      for (const note of notes) note.addedText = note.text;
    } finally {
      for (const thread of selected) this.inserting.delete(thread);
      this.updateCount();
    }
  }

  dispose(): void { this.controller.dispose(); }
}
