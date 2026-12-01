import * as vscode from "vscode";

export interface DiffFile {
  path: string;
  before: vscode.Uri;
  after: vscode.Uri;
}

/** Opens a stable, reusable diff tab and selects the requested file. */
export async function showMultiFileDiff(
  title: string,
  source: vscode.Uri,
  files: readonly DiffFile[],
  path?: string
): Promise<void> {
  const reveal = files.find((file) => file.path === path);
  try {
    const configuration = vscode.workspace.getConfiguration("multiDiffEditor");
    if (configuration.get<boolean>("experimental.fileList") === false) {
      await configuration.update("experimental.fileList", true, vscode.ConfigurationTarget.Global);
    }
  } catch {
    // The file list setting is only available on some VS Code versions.
  }
  try {
    await vscode.commands.executeCommand("_workbench.openMultiDiffEditor", {
      title,
      multiDiffSourceUri: source,
      resources: files.map((file) => ({ originalUri: file.before, modifiedUri: file.after })),
      ...(reveal ? { reveal: { modifiedUri: reveal.after } } : {})
    });
  } catch {
    if (reveal) {
      await vscode.commands.executeCommand("vscode.diff", reveal.before, reveal.after, reveal.path);
    } else {
      await vscode.commands.executeCommand("vscode.changes", title,
        files.map((file): [vscode.Uri, vscode.Uri, vscode.Uri] => [file.after, file.before, file.after]));
    }
    return;
  }
  // The native editor has to open before its file-list actions are available.
  await Promise.allSettled([
    vscode.commands.executeCommand("multiDiffEditor.viewFileListAsTree"),
    vscode.commands.executeCommand("multiDiffEditor.positionFileListLeft")
  ]);
}
