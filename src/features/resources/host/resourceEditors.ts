import * as vscode from "vscode";
import { showMultiFileDiff } from "../../../platform/vscode/multiFileDiff.js";
import { moduleChanges } from "../contracts/moduleDraft.js";
import { resourceFileLabels, type ResourceSession } from "../contracts/resourceSession.js";

/** Ask the configured formatter for edits and leave them in VS Code for review and undo. */
export async function formatApiFiles(root: string, paths: string[], signal?: AbortSignal): Promise<string[]> {
  const edit = new vscode.WorkspaceEdit();
  const changed: string[] = [];
  const versions = new Map<vscode.TextDocument, number>();
  for (const path of paths) {
    signal?.throwIfAborted();
    const uri = vscode.Uri.joinPath(vscode.Uri.file(root), "api", path);
    const document = await vscode.workspace.openTextDocument(uri);
    versions.set(document, document.version);
    const settings = vscode.workspace.getConfiguration("editor", document);
    const size = settings.get<number | string>("tabSize");
    const changes = await vscode.commands.executeCommand<vscode.TextEdit[] | undefined>("vscode.executeFormatDocumentProvider",
      uri, { tabSize: typeof size === "number" ? size : 2, insertSpaces: settings.get("insertSpaces") !== false });
    if (!changes) throw new Error(`No TypeScript formatter available for ${path}.`);
    if (changes.length) {
      edit.set(uri, changes);
      changed.push(path);
    }
  }
  signal?.throwIfAborted();
  if (!changed.length) return changed;
  if ([...versions].some(([document, version]) => document.isClosed || document.version !== version)
    || !await vscode.workspace.applyEdit(edit)) throw new Error("Could not apply formatting. Check the open documents and try again.");
  await vscode.window.showTextDocument(edit.entries()[0]![0]);
  return changed;
}

/** Native read-only documents for changes that have not been written to disk. */
export class ResourceEditors implements vscode.Disposable {
  private readonly documents = new Map<string, string>();
  private registration?: vscode.Disposable;
  private revision = 0;

  dispose(): void {
    this.registration?.dispose();
    this.documents.clear();
  }

  async showGuide(guide: { path: string; content: string; uri: vscode.Uri | undefined }): Promise<void> {
    const uri = guide.uri ?? this.document(guide.path, guide.content);
    try {
      await vscode.commands.executeCommand("markdown.showPreview", uri);
    } catch {
      // Markdown preview can be disabled in VS Code.
      await vscode.window.showTextDocument(uri, { preview: true });
    }
  }

  async showDraft(resource: ResourceSession): Promise<void> {
    const { draft, target } = resource;
    if (!draft) throw new Error("No resource changes to review.");
    const [primary, ...labels] = resourceFileLabels(resource, draft);
    const previous = new Map(target?.files?.map(file => [file.path, file.content]));
    const files = [
      { path: primary!, before: target?.content ?? "", after: draft.content },
      ...(draft.files ?? []).map((file, i) => ({ path: labels[i]!, before: previous.get(file.path) ?? "", after: file.content })),
      ...(draft.apiIndex ? [{ path: labels.at(-1)!, before: draft.apiIndex.previous ?? "", after: draft.apiIndex.content }] : [])
    ];
    // A Skill import can have thousands of files. Open just the selected one.
    if (!target) {
      const file = files.length === 1 ? files[0] : (await vscode.window.showQuickPick(
        files.map(item => ({ label: item.path, item })), { title: "Open draft file" }
      ))?.item;
      if (file) await vscode.window.showTextDocument(this.document(file.path, file.after), { preview: true });
      return;
    }
    const changed = draft.layout ? moduleChanges(target, draft) : files.filter(file => file.before !== file.after);
    if (!changed.length) {
      await vscode.window.showInformationMessage("No changes to apply.");
      return;
    }
    const entries = changed.map(file => {
      const from = "from" in file && file.from || file.path;
      return { path: file.path, before: this.document(from, file.before ?? ""), after: this.document(file.path, file.after ?? "") };
    });
    const only = changed.length === 1 ? changed[0] : undefined;
    const title = only && "from" in only && only.from ? `${only.from} → ${only.path}` : `Dext changes · ${draft.name}`;
    if (entries.length === 1) {
      await vscode.commands.executeCommand("vscode.diff", entries[0]!.before, entries[0]!.after, title);
    } else {
      await showMultiFileDiff(title, vscode.Uri.from({ scheme: "dext-changes", path: `/${this.revision}` }), entries);
    }
  }

  private document(path: string, text: string): vscode.Uri {
    if (!this.registration) {
      this.registration = vscode.Disposable.from(
        vscode.workspace.registerTextDocumentContentProvider("dext-draft", {
          provideTextDocumentContent: uri => this.documents.get(uri.toString())
        }),
        vscode.workspace.onDidCloseTextDocument(document => {
          if (document.uri.scheme === "dext-draft") this.documents.delete(document.uri.toString());
        })
      );
    }
    const uri = vscode.Uri.from({ scheme: "dext-draft", path: `/${++this.revision}/${path}` });
    this.documents.set(uri.toString(), text);
    return uri;
  }
}
