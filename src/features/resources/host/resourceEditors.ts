import * as vscode from "vscode";
import { showMultiFileDiff } from "../../../platform/vscode/multiFileDiff.js";
import { moduleChanges } from "../contracts/moduleDraft.js";
import { resourceFileLabels, type ResourceSession } from "../contracts/resourceSession.js";

/** Native read-only documents for changes that have not been written to disk. */
export class ResourceEditors implements vscode.Disposable {
  private readonly documents = new Map<string, string>();
  private registration?: vscode.Disposable;
  private revision = 0;

  dispose(): void {
    this.registration?.dispose();
    this.documents.clear();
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
