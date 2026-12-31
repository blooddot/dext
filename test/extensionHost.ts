import assert from "node:assert/strict";
import * as vscode from "vscode";
import { DextApplication } from "../src/app/application.js";
import { openDextFileReference, openWorkspaceFileReference, resolveMarkdownImage, VsCodeContextHost } from "../src/platform/vscode/contextHost.js";
import { DextStorage } from "../src/platform/vscode/dextStorage.js";
import { markdownImageRequestSchema } from "../src/features/conversations/contracts/protocol.js";
import { dextMarkdown } from "../src/shared/lib/markdown.js";
import { clipboardFileReferences } from "../src/platform/vscode/clipboardFiles.js";
import { attachmentFileReference, clipboardFileReference, fileAttachment, pastedSelection, rememberSelection, selectionAttachment, terminalSelection, type SelectionTarget } from "../src/platform/vscode/attachments.js";
import { problemReferences, type ProblemTarget } from "../src/platform/vscode/selectionActions.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import type * as Esbuild from "esbuild";
import { moduleDraft } from "../src/features/resources/contracts/moduleDraft.js";
import { formatApiFiles, ResourceEditors } from "../src/features/resources/host/resourceEditors.js";
import { describeApiFlow } from "../src/features/dextApi/host/apiFlow.js";
import { DextRuntime } from "../src/features/dextApi/host/runtime.js";
import { MethodRegistry } from "../src/features/dextApi/domain/registry.js";
import { BUILTIN_METHODS } from "../src/features/dextApi/domain/builtins.js";
import { ContextResolver } from "../src/features/dextApi/host/contextResolver.js";
import { applyPatchHandler } from "../src/platform/vscode/patchHost.js";
import type { AgentResult, ApplyResult, InvocationAst } from "../src/shared/contracts/types.js";
import { renderEditorTabHtml } from "../src/platform/editor-tabs/editorTabHtml.js";
import { renderGalleryPage, renderResourceList } from "../src/features/resources/presentation/resourceDocuments.js";
import { renderHistoryRecord } from "../src/features/conversations/presentation/historyRender.js";

const hostTypesDirectory = `hostFixture${randomUUID().replaceAll("-", "")}`;
const hostTypesPath = `api/${hostTypesDirectory}/hostTypesCommit.ts`;
const hostTypesSpecifier = `dext/api/${hostTypesDirectory}/hostTypesCommit`;

export async function run(): Promise<void> {
  if (process.env.DEXT_PERFORMANCE_TEST === "1") return (await import("./hostPerformance.js")).runPerformance();
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, "Extension Host test opens a workspace folder.");
  // Own the API fixture instead of depending on the author's editable APIs.
  const directory = vscode.Uri.joinPath(folder.uri, ".dext", "api", hostTypesDirectory);
  await vscode.workspace.fs.createDirectory(directory);
  try {
    await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(directory, "hostTypesCommit.ts"), new TextEncoder().encode('export async function hostTypesCommit(): Promise<string> { return "host-types"; }\n'));
    await runHostChecks();
  } finally { await vscode.workspace.fs.delete(directory, { recursive: true }); }
}

async function nativeReferenceTest(app: DextApplication, root: vscode.Uri): Promise<void> {
  const file = vscode.Uri.joinPath(root, "ref source.txt");
  const log = "terminal-0123456789abcdef01234567.log";
  const image = "0123456789abcdef01234567.png";
  const video = "0123456789abcdef01234567.mp4";
  const storage = app.storage.directory("attachments", "global");
  const api = vscode.Uri.joinPath(root, ".dext", "api", hostTypesDirectory, "refs.ts");
  await vscode.workspace.fs.createDirectory(storage);
  await vscode.workspace.fs.writeFile(file, new TextEncoder().encode("first\nold line\nlast"));
  await vscode.workspace.fs.writeFile(api, new TextEncoder().encode(
    'import {ref, type Ref} from "dext"; export const read = (input: string | readonly Ref[]) => ref.resolve(input);'));
  const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
  const range = new vscode.Range(1, 0, 1, 3);
  try {
    await editor.edit(edit => edit.replace(range, "new"));
    editor.selection = new vscode.Selection(range.start, range.end);
    for (const name of [log, image, video]) {
      await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(storage, name),
        name === log ? new TextEncoder().encode("terminal output") : new Uint8Array([255, 0, 254]));
    }
    const run = await app.executeInput([
      'import { ref } from "dext";',
      'import { read } from "dext/api/' + hostTypesDirectory + '/refs";',
      'const items = await read([ref.file("ref source.txt#L2,1-L2,4"),{kind:"file",path:"ref source.txt#L2,5-L2,9"},ref.selection(),ref.activeFile(),ref.dir(".dext")]);',
      'const media = await read("' + [log, image, video].map(name => "@.dext-global/attachments/" + name).join(" ") + '");',
      'console.log(JSON.stringify([...items,...media].map(r=>[r.kind,r.content??r.mediaType??r.path])));'
    ].join("\n"));
    assert.equal(run.steps?.length, 1, "resolve does not add a history step");
    assert.deepEqual(JSON.parse(run.steps[0]!.stream!.text), [
      ["codeRef", "new"], ["codeRef", "line"], ["codeRef", "new"], ["codeRef", "first\nnew line\nlast"], ["dirRef", ".dext"],
      ["codeRef", "terminal output"], ["media", "image"], ["media", "video"]
    ]);
    const registry = new MethodRegistry();
    registry.registerMany(BUILTIN_METHODS, "builtin");
    const resolver = new ContextResolver(new VsCodeContextHost());
    const plan = await resolver.resolve({
      method: "plan", kind: "invocation", source: "code",
      arguments: [{ name: "input", value: { kind: "file", path: "ref source.txt#L2,1-L2,4" } }]
    }, registry.get("plan")!);
    assert.equal(plan.arguments.input, "@" + file.toString() + "#L2,1-L2,4");
    assert.deepEqual(plan.context.map(item => item.content), ["new"]);
    for (const path of ["ref source.txt#L9,1-L10,1", "missing-ref.txt", vscode.Uri.joinPath(storage, log).toString()]) {
      await assert.rejects(app.executeInput('import {ref} from "dext"; await ref.resolve(ref.file(' + JSON.stringify(path) + '));'), /ref\.resolve\[0\]/);
    }
  } finally {
    await editor.document.save();
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    for (const target of [file, api, ...[log, image, video].map(name => vscode.Uri.joinPath(storage, name))]) {
      await vscode.workspace.fs.delete(target, { useTrash: false });
    }
  }
}

async function runHostChecks(): Promise<void> {
  const extension = vscode.extensions.getExtension("blooddot.dext");
  assert.ok(extension, "Dext extension is discoverable.");
  await extension.activate();
  assert.equal(extension.isActive, true, "Dext extension activates.");
  await autoApplyPatchHostTest();
  await resourcePaintHostTest(extension.extensionUri);

  assert.deepEqual(vscode.workspace.getConfiguration("dext").inspect<string[]>("agentCli")?.defaultValue, ["codex", "claude", "deepseek-harness", "pi"]);
  const commands = await vscode.commands.getCommands(true);
  assert.ok(commands.includes("dext.configureAgent"));
  for (const command of ["dext.fixProblem", "dext.review.fix", "dext.verifyMcpServer", "dext.history.changes", "dext.history.export", "dext.history.summarize"]) {
    assert.ok(commands.includes(command), command);
  }
  assert.deepEqual(commands.filter((command) => command.startsWith("dext.") && /completion/i.test(command)), [], "Retired inline completion commands must not be registered.");
  assert.ok(commands.includes("dext.focus"), "Focus command is registered.");
  assert.ok(commands.includes("dext.reloadMethods"), "Reload command is registered.");
  assert.ok(commands.includes("dext.openHistory"), "History command is registered.");
  assert.ok(!commands.includes("dext.history.renameTurn"), "Turn rename command is retired.");
  assert.ok(commands.includes("dext.history.copyTurn"), "Turn copy command is registered.");
  assert.ok(commands.includes("dext.history.retryTurn"), "Turn retry command is registered.");
  assert.ok(!commands.includes("dext.history.continueTurn"), "Retired Code continue command must not be registered.");
  assert.ok(commands.includes("dext.history.deleteTurn"), "Turn delete command is registered.");
  assert.ok(commands.includes("dext.openWorkspaceTrust"), "Workspace Trust command is registered.");
  assert.ok(commands.includes("dext.workspaceTrustedStatus"), "Trusted workspace title action is registered.");
  assert.ok(commands.includes("dext.workspaceUntrustedStatus"), "Untrusted workspace title action is registered.");
  assert.ok(commands.includes("dext.triggerSuggest"), "Suggest command is registered.");
  assert.ok(commands.includes("dext.triggerParameterHints"), "Parameter hints command is registered.");
  assert.ok(commands.includes("dext.addSelectionToChat"), "Selection attachment command is registered.");
  assert.ok(commands.includes("dext.addOutputToChat"), "Output selection command is registered.");
  for (const action of ["comment", "insert", "save", "cancel", "edit", "remove", "collect"]) {
    assert.ok(commands.includes("dext.review." + action), `Diff review action ${action} is registered.`);
  }
  assert.ok(commands.includes("dext.addProblemToChat"), "Problem action is registered.");
  assert.ok(commands.includes("dext.fixProblem"), "Problem fix action is registered.");
  assert.ok(commands.includes("dext.addTerminalSelectionToChat"), "Terminal selection action is registered.");
  assert.ok(commands.includes("dext.copySelectionWithContext"), "Context copy command is registered.");
  assert.ok(commands.includes("dext.copyFilePathWithFiles"), "Explorer file copy command is registered.");
  assert.ok(commands.includes("dext.copyFilePathWithLine"), "Editor file copy command is registered.");
  assert.ok(commands.includes("dext.addFileToChat"), "File attachment command is registered.");
  assert.ok(commands.includes("dext.setMcpAccessToken"), "Set MCP access token command is registered.");
  assert.ok(commands.includes("dext.clearMcpAccessToken"), "Clear MCP access token command is registered.");
  assert.ok(commands.includes("dext.verifyMcpServer"), "Verify MCP server command is registered.");
  assert.equal(
    vscode.workspace.getConfiguration("dext").get("captureSelectionOnCopy"),
    true,
    "Selection capture is enabled by default."
  );

  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, "Extension Host test opens a workspace folder.");
  const file = vscode.Uri.joinPath(folder.uri, "package.json");
  // A locked desktop may let Chromium report focus and a successful write
  // while the OS exposes no formats. Probe the host independently of Dext.
  const originalClipboard = await vscode.env.clipboard.readText();
  const probe = `__dext_clipboard_probe_${randomUUID()}__`;
  await vscode.env.clipboard.writeText(probe);
  const clipboardBaseline = await vscode.env.clipboard.readText() === probe;
  if (!clipboardBaseline) {
    console.warn("VS Code Extension Host clipboard baseline is unavailable. OS clipboard assertions are skipped.");
  }
  await vscode.env.clipboard.writeText(originalClipboard);
  if (process.env.DEXT_SKIP_MONACO_CSP !== "1") {
    await monacoWebviewHostTest(extension.extensionUri, await composerTypesForTest(), clipboardBaseline);
  }
  const document = await vscode.workspace.openTextDocument(file);
  const editor = await vscode.window.showTextDocument(document);
  const copiedText = document.getText(new vscode.Range(0, 0, 0, 1));
  editor.selection = new vscode.Selection(0, 0, 0, 1);
  assert.equal(vscode.window.activeTextEditor, editor, "The source editor is active before context copy.");
  assert.equal(editor.selection.isEmpty, false, "The context-copy selection is nonempty.");
  const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", file);
  assert.ok(!lenses?.some((lens) => lens.command?.command === "dext.addSelectionToChat"), "Selecting code does not insert a Dext CodeLens row.");
  const selectionHovers = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", file, editor.selection.active);
  const selectionAction = selectionHovers?.flatMap((hover) => hover.contents)
    .find((content): content is vscode.MarkdownString => typeof content !== "string" && "value" in content && content.value.includes("command:dext.addSelectionToChat?"));
  assert.ok(selectionAction, "Selected code exposes Add to Dext in an overlay hover at the caret.");
  assert.deepEqual(selectionAction.isTrusted, { enabledCommands: ["dext.addSelectionToChat"] });
  const args = /command:dext.addSelectionToChat\?([^\s]+)/.exec(selectionAction.value)?.[1];
  assert.ok(args, "The hover link includes the captured selection.");
  const target = (JSON.parse(decodeURIComponent(args)) as SelectionTarget[])[0]!;
  assert.equal(target.uri, file.toString(), "The selection action captures the original file.");
  editor.selection = new vscode.Selection(1, 0, 1, 0);
  const selectedSnapshot = await selectionAttachment(target);
  assert.equal(selectedSnapshot.text, copiedText, "Clicking the action uses the captured selection even after the caret moves.");
  const clearedHovers = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", file, editor.selection.active);
  assert.ok(!clearedHovers?.flatMap((hover) => hover.contents).some((content) =>
    typeof content !== "string" && "value" in content && content.value.includes("command:dext.addSelectionToChat?")), "Clearing the selection removes the hover action.");
  const diagnostics = vscode.languages.createDiagnosticCollection("dext-hover-test");
  try {
    const problem = new vscode.Diagnostic(new vscode.Range(1, 2, 1, 6), "Fixture error", vscode.DiagnosticSeverity.Error);
    problem.source = "fixture";
    problem.code = 7008;
    diagnostics.set(file, [problem]);
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", file, new vscode.Position(1, 3));
    const link = hovers.flatMap(hover => hover.contents)
      .find((part): part is vscode.MarkdownString => typeof part !== "string" && "value" in part && part.value.includes("command:dext.addProblemToChat?"));
    assert.deepEqual(link?.isTrusted, { enabledCommands: ["dext.addProblemToChat", "dext.fixProblem"] });
    const encoded = /command:dext.addProblemToChat\?([^\s]+)/.exec(link.value)?.[1];
    assert.ok(encoded, "A diagnostic hover offers Add to Dext without a selection.");
    const [problemTarget] = JSON.parse(decodeURIComponent(encoded)) as ProblemTarget[];
    assert.deepEqual(await problemReferences(problemTarget!), ["@package.json#L2,3-L2,7 error fixture 7008 Fixture error"]);
  } finally {
    diagnostics.dispose();
  }
  editor.selection = new vscode.Selection(0, 0, 0, 1);
  try {
    await vscode.commands.executeCommand("copyFilePath", file);
    if (clipboardBaseline) {
      const paths = await vscode.env.clipboard.readText();
      assert.deepEqual(await clipboardFileReferences(paths), [
        { expression: "@package.json", payload: "package.json" }
      ], "VS Code Copy Path resolves to the original workspace file reference.");
    }
    const submittedText = await vscode.commands.executeCommand<string>("dext.copySelectionWithContext");
    assert.equal(submittedText, copiedText, "Context copy submits the exact selection text.");
    if (clipboardBaseline) {
      assert.equal(await vscode.env.clipboard.readText(), copiedText, "Context copy writes exact selection text.");
    }
    // A multi-cursor copy is VS Code's own: every selection travels, not just
    // the primary one Dext can stage a reference for.
    editor.selections = [new vscode.Selection(0, 0, 0, 1), new vscode.Selection(1, 2, 1, 6)];
    const perSelection = editor.selections.map((selection) => document.getText(selection));
    await vscode.commands.executeCommand("dext.copySelectionWithContext");
    if (clipboardBaseline) {
      const deadline = Date.now() + 1_000;
      let multiText = await vscode.env.clipboard.readText();
      while (!perSelection.every((text) => multiText.includes(text)) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        multiText = await vscode.env.clipboard.readText();
      }
      for (const text of perSelection) {
        assert.ok(multiText.includes(text), `A multi-cursor copy keeps "${text}".`);
      }
      assert.notEqual(multiText, perSelection[0], "A multi-cursor copy is not reduced to the primary selection.");
    }
    editor.selections = [new vscode.Selection(0, 0, 0, 1)];
    // A selection outside the workspace is a file chip too: only the encoded
    // file URI can name it, and no relative path can. A CRLF file also proves
    // the clipboard round trip keeps the text the reference was built from.
    const crlf = String.fromCharCode(13, 10);
    const outsideDirectory = await mkdtemp(join(tmpdir(), "dext-outside-"));
    try {
      const outsideUri = vscode.Uri.file(join(outsideDirectory, "outside.ts"));
      await vscode.workspace.fs.writeFile(outsideUri, new TextEncoder().encode(`alpha${crlf}beta${crlf}`));
      const outsideDocument = await vscode.workspace.openTextDocument(outsideUri);
      const outsideEditor = await vscode.window.showTextDocument(outsideDocument);
      outsideEditor.selection = new vscode.Selection(0, 0, 1, 4);
      assert.equal(vscode.workspace.getWorkspaceFolder(outsideDocument.uri), undefined, "The external fixture is outside the workspace.");
      assert.equal(
        await vscode.commands.executeCommand<string>("dext.copySelectionWithContext"),
        `alpha${crlf}beta`,
        "An external copy submits the exact selection text."
      );
      const externalPayload = `${outsideDocument.uri.toString()}#L1,1-L2,5`;
      const externalTarget: SelectionTarget = {
        uri: outsideDocument.uri.toString(),
        version: outsideDocument.version,
        range: { start: { line: 0, character: 0 }, end: { line: 1, character: 4 } }
      };
      assert.deepEqual(
        clipboardFileReference((await selectionAttachment()).reference),
        { payload: externalPayload, expression: `@${externalPayload}` },
        "An external selection becomes a file URI chip with its range."
      );
      assert.deepEqual(
        attachmentFileReference(await selectionAttachment(externalTarget)),
        { payload: externalPayload, expression: `@${externalPayload}` },
        "Add to Dext builds the same file URI chip for an external selection."
      );
      await vscode.commands.executeCommand("dext.addSelectionToChat", externalTarget);
      await vscode.commands.executeCommand("dext.addFileToChat", outsideUri);
      // The Dext input owns the focus by the time the user pastes, so the
      // reference comes from the selection Dext remembered, not from whichever
      // editor happens to be active. `alpha<CRLF>beta` was copied above.
      rememberSelection(outsideEditor);
      await vscode.window.showTextDocument(document);
      const remembered = await pastedSelection(`alpha${crlf}beta`);
      assert.deepEqual(
        remembered && { uri: remembered.uri, range: remembered.range },
        { uri: outsideDocument.uri.toString(), range: externalTarget.range },
        "A paste after the external editor lost focus keeps the file reference."
      );
      assert.equal(
        await pastedSelection("alpha but not the selection"),
        undefined,
        "A paste of other text stays ordinary text."
      );
      // A diff, a local-history snapshot or an unsaved editor has no path an
      // agent could open, so the caller keeps plain text instead of a copy.
      const scratch = await vscode.workspace.openTextDocument({ language: "typescript", content: "const scratch = 1;\n" });
      const scratchTarget: SelectionTarget = {
        uri: scratch.uri.toString(),
        version: scratch.version,
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }
      };
      // VS Code may add a dirty untitled document to the tab group later.
      // Own its tab now and discard only this fixture before counting History tabs.
      await vscode.window.showTextDocument(scratch, { preview: false });
      try {
        assert.equal(
          attachmentFileReference(await selectionAttachment(scratchTarget)),
          undefined,
          "A document with no file path of its own gets no chip."
        );
      } finally {
        assert.equal(vscode.window.activeTextEditor?.document, scratch);
        await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        await eventually(() => Promise.resolve(scratch.isClosed), "the untitled attachment fixture to close");
      }
    } finally {
      // Windows keeps a handle on the editor's file until VS Code lets it go;
      // leaving a directory in the OS temp folder is harmless.
      await rm(outsideDirectory, { recursive: true, force: true }).catch(() => undefined);
      await vscode.window.showTextDocument(document);
    }
    await userDataPlanTest();
    if (clipboardBaseline) await terminalSelectionTest();
  } finally {
    await vscode.env.clipboard.writeText(originalClipboard);
  }

  await vscode.commands.executeCommand("dext.addSelectionToChat");
  editor.selection = new vscode.Selection(1, 0, 1, 0);
  await vscode.commands.executeCommand("dext.addSelectionToChat", target);
  await vscode.commands.executeCommand("dext.addFileToChat", file);
  await vscode.commands.executeCommand("dext.addFileToChat", folder.uri);

  const refStorage = await mkdtemp(join(tmpdir(), "dext-ref-storage-"));
  const refApp = new DextApplication(undefined, undefined, vscode.Uri.file(refStorage));
  try {
    await refApp.reload();
    await nativeReferenceTest(refApp, folder.uri);
  } finally {
    await refApp.dispose();
    await rm(refStorage, { recursive: true, force: true, maxRetries: 10 });
  }
  const app = new DextApplication();
  await app.reload();
  const codeDiagnostics = vscode.languages.createDiagnosticCollection("dext-test");
  try {
    codeDiagnostics.set(vscode.Uri.joinPath(folder.uri, "package.json"), [
      Object.assign(new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), "test issue", vscode.DiagnosticSeverity.Warning), { source: "dext-test" })
    ]);
    const result = await app.executeInput('import { problems } from "dext"; await problems.list({ source: "dext-test", echo: true });');
    const report = result.executions[0]?.result;
    assert.ok(report?.kind === "problemsList");
    assert.equal(report.items[0]?.path, "package.json");
  } finally { codeDiagnostics.dispose(); }
  // Code mode is TypeScript, and `@path` tokens are the references it attaches.
  const response = await app.executeInput([
    "import { ask } from \"dext\";",
    "const answer = await ask({ input: \"Explain @package.json#L1,1-L1,2\" });",
    ""
  ].join("\n"));
  const snapshot = response.executions[0];
  assert.equal(snapshot?.result.kind, "ask", "A Code run resolves an inline file reference.");

  // A workspace API is an ordinary module reached through the alias, so a Code run
  // imports it the same way. The fixture belongs to this test: the repository's own
  // APIs are the author's to edit, and reading one fails whenever it is mid-save or
  // about to be restructured.
  const fixtureDirectory = vscode.Uri.joinPath(folder.uri, ".dext", "api", "host-test");
  const fixture = vscode.Uri.joinPath(fixtureDirectory, "echo.ts");
  await vscode.workspace.fs.createDirectory(fixtureDirectory);
  try { await vscode.workspace.fs.delete(fixture); } catch { /* Not left behind. */ }
  await vscode.workspace.fs.writeFile(fixture, new TextEncoder().encode(
    'export async function echo(): Promise<string> {\n  return "fixture-ok";\n}\n'
  ));
  try {
    const apiRun = await app.executeInput([
      'import { echo } from "dext/api/host-test/echo";',
      "console.log(await echo());",
      ""
    ].join("\n"));
    assert.equal(apiRun.steps?.at(-1)?.stream?.text, "fixture-ok\n", "`dext/api/<id>` resolves, imports and runs.");
  } finally {
    await vscode.workspace.fs.delete(fixture);
    await vscode.workspace.fs.delete(fixtureDirectory);
  }
  await openWorkspaceFileReference("package.json#L1,1-L1,2");
  assert.equal(
    vscode.window.activeTextEditor?.selection.isEqual(new vscode.Selection(0, 0, 0, 1)),
    true,
    "Opening a file reference selects its exact range."
  );
  await assert.rejects(
    openWorkspaceFileReference("../outside.txt"),
    /inside the current workspace/,
    "Opening a file reference rejects workspace traversal."
  );

  // Code mode is plain TypeScript now: completion, hover, signature help and F12
  // come from Monaco's TypeScript worker inside the composer (covered by the UI
  // labs and test/dextTypes.test.ts), so the host only checks that its own
  // trigger commands keep focus in the composer.
  await vscode.commands.executeCommand("dext.triggerSuggest");
  assert.ok(vscode.window.activeTextEditor?.document.uri.toString().length, "Suggest keeps a document active.");
  await vscode.commands.executeCommand("dext.triggerParameterHints");
  const activeGroup = vscode.window.tabGroups.activeTabGroup;
  const tabCount = activeGroup.tabs.length;
  await vscode.commands.executeCommand("dext.openHistory");
  await eventually(() => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    return Promise.resolve(input instanceof vscode.TabInputWebview && input.viewType.endsWith("dext.history"));
  }, "the History webview to become active");
  const historyTab = vscode.window.tabGroups.activeTabGroup.activeTab;
  if (!historyTab) throw new Error("Dext History did not open an active tab.");
  assert.equal(historyTab.label, "Dext History", "History tab has a clear output title.");
  assert.ok(historyTab.input instanceof vscode.TabInputWebview, "History opens as an independent webview tab.");
  if (historyTab.input instanceof vscode.TabInputWebview) {
    assert.ok(historyTab.input.viewType.endsWith("dext.history"), "History uses the Dext History webview.");
  }
  assert.equal(vscode.window.tabGroups.activeTabGroup, activeGroup, "History stays in the same editor group.");
  assert.equal(vscode.window.tabGroups.activeTabGroup.tabs.length, tabCount + 1, "History adds one tab beside the current file.");
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  await eventually(() => Promise.resolve(!activeGroup.tabs.includes(historyTab)), "the History tab to close");
  assert.equal(vscode.window.tabGroups.activeTabGroup.tabs.length, tabCount, "Closing History leaves the original tab intact.");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await vscode.commands.executeCommand("dext.reloadMethods");
  await vscode.commands.executeCommand("dext.focus");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await verifyEditorTabs();
  await verifyGeneratedDextProject(folder);
}

async function autoApplyPatchHostTest(): Promise<void> {
  const file = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0]!.uri, ".dext", `host-patch-${randomUUID()}.txt`);
  const registry = new MethodRegistry();
  registry.registerMany(BUILTIN_METHODS, "builtin");
  const resolver = new ContextResolver({
    selection: async () => undefined, activeFile: async () => undefined,
    file: async () => undefined, symbol: async () => undefined, dir: async () => undefined
  });
  const runtime = new DextRuntime(registry, resolver, undefined, { applyPatch: applyPatchHandler });
  runtime.setWorkspaceRoot(vscode.workspace.workspaceFolders![0]!.uri.fsPath);
  runtime.setWorkspaceTrusted(vscode.workspace.isTrusted);
  runtime.setAgentProfiles([{ id: "codex", label: "Codex", provider: "codex", command: "codex", models: [] }]);
  runtime.setAgentSelection({ profileId: "codex" });
  const call: InvocationAst = {
    kind: "invocation", method: "agent", source: "code",
    arguments: [{ name: "input", value: "edit" }, { name: "apply", value: false }, { name: "patch", value: true }]
  };
  const patch = (before: string, after: string): AgentResult => ({
    kind: "agent", text: "Done", patch: { kind: "patch", title: "Host test", changes: [{ uri: file.toString(), before, after }] }
  });
  const applyCall = (result: AgentResult): InvocationAst => ({ kind: "invocation", method: "apply", source: "code", arguments: [{ name: "result", value: result }] });
  try {
    await vscode.workspace.fs.writeFile(file, new TextEncoder().encode("before"));
    runtime.setAgentRunner({ run: async () => patch("before", "after") });
    const response = await runtime.execute(call);
    assert.equal(new TextDecoder().decode(await vscode.workspace.fs.readFile(file)), "after", "Agent patches are saved before returning.");
    assert.equal(response.patchApplication?.status, "applied");
    assert.equal((response.result as AgentResult).patch, undefined);
    assert.equal(((await runtime.execute(applyCall(response.result as AgentResult))).result as ApplyResult).status, "unchanged");
    const html = renderHistoryRecord({ id: "patch", createdAt: 1, input: "edit", process: [], output: "", response: { kind: "workflow", executions: [response] } });
    assert.match(html, /Automatically applied changes to 1 file/);
    assert.doesNotMatch(html, /patch-review|data-review-uri|data-diff-mode|agent-file-change/);

    // Explicit apply keeps validating the caller's original patch.
    assert.equal(((await runtime.execute(applyCall(patch("after", "explicit")))).result as ApplyResult).status, "applied");
    assert.equal(((await runtime.execute(applyCall(patch("after", "explicit")))).result as ApplyResult).status, "conflict");
    const failed = await runtime.execute(call);
    assert.equal(failed.patchApplication?.status, "conflict");
    const failureHtml = renderHistoryRecord({ id: "conflict", createdAt: 1, input: "edit", process: [], output: "", response: { kind: "workflow", executions: [failed] } });
    assert.match(failureHtml, /Auto-apply conflict/);
    assert.match(failureHtml, /changed after/);
    assert.equal(new TextDecoder().decode(await vscode.workspace.fs.readFile(file)), "explicit");
    console.log("PASS automatic patch save, consumed result, explicit apply compatibility and visible conflict");
  } finally { await vscode.workspace.fs.delete(file); }
}

/**
 * A workspace's generated `.dext` project is what the editor's TypeScript service
 * reads: the declaration beside its APIs, the `paths` project that maps `dext` at it,
 * and the ESM marker. Every path in those files is relative, so the project can be
 * committed and type-checked on another machine, and each one is regenerated when it
 * drifts from what this version of the extension writes. A workspace's own MCP
 * manifests take part in that declaration; a globally configured server cannot,
 * because the committed file has to be the same text for everyone.
 */
async function verifyGeneratedDextProject(folder: vscode.WorkspaceFolder): Promise<void> {
  const storage = vscode.Uri.file(await mkdtemp(join(tmpdir(), "dext-types-host-")));
  const app = new DextApplication(undefined, undefined, storage);
  await app.reload();
  const directory = vscode.Uri.joinPath(folder.uri, ".dext");
  const declaration = vscode.Uri.joinPath(directory, "api", "dext.d.ts");
  const handbook = vscode.Uri.joinPath(directory, "HANDBOOK.md");
  const workflows = vscode.Uri.joinPath(directory, "handbook", "workflows.md");
  const guide = vscode.Uri.joinPath(directory, "handbook", "ui-guide.md");
  const tsconfig = vscode.Uri.joinPath(directory, "tsconfig.json");
  const marker = vscode.Uri.joinPath(directory, "package.json");
  const read = async (uri: vscode.Uri): Promise<string> => new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));

  await vscode.commands.executeCommand("dext.reloadMethods");
  await eventually(async () => {
    try { await vscode.workspace.fs.stat(declaration); return true; } catch { return false; }
  }, "the workspace declaration");
  await vscode.workspace.fs.stat(tsconfig);
  await vscode.workspace.fs.stat(marker);
  const manual = await read(handbook);
  const guideText = await read(guide);
  const examples = await read(vscode.Uri.joinPath(directory, "handbook", "ui-examples.md"));
  assert.ok(guideText.includes("**Custom frames**") && guideText.includes("staggerMs"));
  assert.ok(examples.includes("ui.motion(") && examples.includes(".build()") && !examples.includes("{{"));
  assert.equal((await app.uiGuide()).uri?.toString(), guide.toString());
  assert.ok(manual.includes("](./handbook/ui-guide.md)") && manual.includes("](./handbook/workflows.md)"));
  const uiChapter = await read(workflows);
  assert.ok(uiChapter.includes("](./ui-guide.md)") && uiChapter.includes("ui.Dialog") && !uiChapter.includes("ui.Workflow progress"));
  assert.match(manual, /# Dext (使用手册|Handbook)/);
  const dextConfig = vscode.workspace.getConfiguration("dext");
  const original = dextConfig.inspect<string>("outputLanguage")?.workspaceValue;
  const chinese = manual.includes("# Dext 使用手册");
  assert.ok(guideText.includes(chinese ? "# Dext 界面设计指南" : "# Dext UI Guide"));
  try {
    await dextConfig.update("outputLanguage", chinese ? "en" : "zh-CN", vscode.ConfigurationTarget.Workspace);
    const heading = chinese ? "# Dext Handbook" : "# Dext 使用手册";
    await eventually(async () => (await read(handbook)).includes(heading), "the handbook to follow the workspace language");
    assert.ok((await read(workflows)).includes(chinese ? "## Interactive UI" : "## 交互与展示"));
    const nextTitle = chinese ? "# Dext UI Guide" : "# Dext 界面设计指南";
    await eventually(async () => (await read(guide)).includes(nextTitle), "the UI guide to follow the workspace language");
  } finally {
    await dextConfig.update("outputLanguage", original, vscode.ConfigurationTarget.Workspace);
    await eventually(async () => (await read(handbook)) === manual && (await read(guide)) === guideText, "the original handbook and guide language");
  }
  assert.ok(manual.includes("Dext: Focus Input"));
  const editors = new ResourceEditors();
  try {
    await editors.showGuide(await app.uiGuide());
    await eventually(async () => !!vscode.window.tabGroups.activeTabGroup.activeTab?.label.toLowerCase().includes("ui-guide"), "the UI guide editor");
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    console.log("UI Guide opened and followed the handbook language.");
  } finally {
    editors.dispose();
  }

  const text = await read(declaration);
  assert.equal(text, app.dextDeclaration(), "The workspace declaration is the one the extension describes.");
  assert.ok(text.includes(`declare module "dext"`), "The declaration declares the dext module.");
  assert.ok(text.includes("export function ask("), "Every built-in API is declared.");
  assert.ok(text.includes("export const api:") && text.includes("api.create") && text.includes("api.refactor"));
  assert.ok(!text.includes("refactorApi"));
  assert.ok(!text.includes("PrintResult"), "The removed print result is not declared.");
  // F12 and `Open built-in API definition` open the file the project maps.
  assert.equal(app.dextTypesPath(), declaration.fsPath, "The workspace's declaration is the one the editor opens.");

  // The composer cannot read the workspace, so the API modules travel to it as
  // virtual files, resolved by the project's own `dext/api/*` mapping.
  const composer = await app.composerTypes();
  assert.deepEqual(composer.apiPaths.slice(0, 3), ["./api/*.ts", "./api/*.mts", "./api/*/index.ts"], "The composer resolves the workspace mapping before global APIs.");
  assert.ok(composer.apiPaths.slice(3).every((path) => path.startsWith("./__dext-global-api__/")), "Additional mappings belong to the composer global API root.");
  const apiModule = composer.modules.find((entry) => entry.path === hostTypesPath);
  assert.ok(apiModule, "The workspace's own API module reaches the composer.");
  assert.equal(apiModule.specifier, hostTypesSpecifier, "It is reached by the specifier the kernel resolves.");
  const commitSource = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, ".dext", ...hostTypesPath.split("/"))));
  assert.equal(apiModule.content, commitSource, "It travels as the source the worker types against, whatever it exports.");
  assert.equal(composer.modules.some((entry) => entry.path === "api/dext.d.ts"), false, "The generated declaration stays the ambient library.");
  // The composer's worker has no `node_modules`, so the Node declarations a project
  // installs for its own API files travel too: `import fs from "node:fs/promises"`
  // runs in the kernel, and without these it was a `Cannot find module` that also
  // disabled Run.
  const nodeType = composer.nodeTypes.find((entry) => entry.path === "fs/promises.d.ts");
  assert.ok(nodeType, "The workspace's @types/node reaches the composer.");
  assert.ok(nodeType.content.includes('declare module "node:fs/promises"'), "It is the declaration that answers the import.");

  const config = JSON.parse(await read(tsconfig)) as {
    compilerOptions: { erasableSyntaxOnly?: boolean; paths?: Record<string, string[]> };
  };
  assert.equal(config.compilerOptions.erasableSyntaxOnly, true, "The project matches what the kernel runs.");
  assert.deepEqual(config.compilerOptions.paths?.dext, ["./api/dext.d.ts"], "The project maps dext at the declaration beside the APIs.");
  // The substitution carries an extension because the project resolves modules like
  // Node: `dext/api/team/analyze` has to name `api/team/analyze.ts`.
  assert.equal(config.compilerOptions.paths?.["dext/api/*"]?.[0], "./api/*.ts", "Workspace APIs stay addressable.");
  assert.equal((await read(tsconfig)).includes(storage.fsPath.replaceAll("\\", "/")), false, "The committed project carries no machine path.");
  assert.deepEqual(JSON.parse(await read(marker)), { type: "module", devDependencies: { "@types/node": "^22" } },
    "The directory is ESM, so top-level await is not a diagnostic, and it declares the Node types its API files compile against.");

  // A generated file that drifted is rewritten on the next reload. The editor project
  // used to map `dext` at a machine path in Dext's storage and `dext/api/*` at a
  // substitution that resolved no `dext/api/<id>` import at all.
  const drifted = JSON.parse(await read(tsconfig)) as { compilerOptions: { paths: Record<string, string[]> } };
  drifted.compilerOptions.paths.dext = ["c:/stale/dext.d.ts"];
  drifted.compilerOptions.paths["dext/api/*"] = ["./api/*"];
  await vscode.workspace.fs.writeFile(tsconfig, new TextEncoder().encode(`${JSON.stringify(drifted, null, 2)}\n`));
  await vscode.workspace.fs.writeFile(declaration, new TextEncoder().encode(`${text}\n// tampered\n`));
  await vscode.workspace.fs.writeFile(handbook, new TextEncoder().encode(`${manual}\nstale\n`));
  await vscode.commands.executeCommand("dext.reloadMethods");
  await eventually(
    async () => (await read(tsconfig)).includes('"./api/dext.d.ts"') && !(await read(declaration)).includes("tampered"),
    "the repaired workspace project"
  );
  const repaired = JSON.parse(await read(tsconfig)) as { compilerOptions: { paths: Record<string, string[]> } };
  assert.deepEqual(repaired.compilerOptions.paths["dext/api/*"], ["./api/*.ts", "./api/*.mts", "./api/*/index.ts"], "The substitution that redeclares the extension is restored.");
  assert.equal(await read(declaration), app.dextDeclaration(), "The tampered declaration is regenerated.");
  assert.equal(await read(handbook), manual, "API reload restores the bundled handbook.");

  // A project manifest contributes to the committed declaration, so a teammate without
  // Dext still type-checks `mcp.<server>.<tool>`.
  //
  // The fixture lives in this repository's own `.dext/mcp`, which the extension reads
  // for the workspace it is running in. It is removed again below, and a leftover from
  // an interrupted run is removed first: a stale fixture would leave the committed
  // declaration describing a server the project does not have.
  const manifests = vscode.Uri.joinPath(directory, "mcp");
  const fixture = vscode.Uri.joinPath(manifests, "host-fixture.jsonc");
  await vscode.workspace.fs.createDirectory(manifests);
  try { await vscode.workspace.fs.delete(fixture); } catch { /* Not left behind. */ }
  try {
    await vscode.workspace.fs.writeFile(fixture, new TextEncoder().encode(`${JSON.stringify({
      name: "hostfixture",
      transport: "stdio",
      command: "fixture-mcp",
      tools: [{
        name: "ping",
        description: "Ping the fixture",
        inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
        outputSchema: { type: "object", properties: { pong: { type: "string" } }, required: ["pong"] }
      }]
    }, null, 2)}\n`));
    await vscode.commands.executeCommand("dext.reloadMethods");
    await eventually(async () => (await read(declaration)).includes("HostfixturePingResult"), "the manifest's tool in the declaration");
    const withTool = await read(declaration);
    assert.ok(withTool.includes("ping(options?: Record<string, unknown>): Promise<HostfixturePingResult>;"), "The tool is named with the result its manifest declares.");
    assert.ok(withTool.includes("Arguments: text: string"), "The manifest's argument contract rides the hover text.");
    // The composer is handed this same text, so it types the tool too.
    await app.reload();
    assert.equal(withTool, app.dextDeclaration(), "The composer is handed the same declaration the project maps.");
  } finally {
    await vscode.workspace.fs.delete(fixture);
    await vscode.commands.executeCommand("dext.reloadMethods");
    await eventually(async () => !(await read(declaration)).includes("HostfixturePingResult"), "the declaration without the fixture manifest");
  }
  // Check the packaged worker and real directory import using only the owned fixture.
  const assets = join(__dirname, "structure-index");
  app.setApiFlowAnalyzer((text, name) => describeApiFlow(text, assets, name), assets);
  const name = hostTypesDirectory + ".answer";
  const target = await app.saveResource({ type: "api", scope: "project", draft: {
    name, content: "export function answer(): number { return 42; }"
  } });
  const draft = {
    name, content: 'import { value } from "./answer/data.ts";\nexport function answer(): number { return value; }',
    files: [{ path: "api/" + hostTypesDirectory + "/answer/data.ts", content: "export const value = 42;" }]
  };
  const changed = { ...draft, files: draft.files.map(file => ({ ...file, content: "export const value = 43;" })) };
  await assert.rejects(app.saveResource({ type: "api", scope: "project", target, draft: changed, refactor: "split" }), /API behavior differs/);
  await app.saveResource({ type: "api", scope: "project", target, draft, refactor: "split" });
  const result = await app.executeInput(`import { ${hostTypesDirectory} } from "dext/api/${hostTypesDirectory}"; console.log(${hostTypesDirectory}.answer());`);
  assert.equal(result.steps?.[0]?.stream?.text.trim(), "42");
  const graph = await app.readApiGraph("project");
  const group = graph.target(target.path, "dependencies", false);
  assert.deepEqual(group.files, draft.files);
  assert.deepEqual(group.selection?.entries, [target.path]);
  const helper = graph.target(hostTypesDirectory + "/answer/data.ts", "single", false);
  const helperDraft = { name: helper.name, content: "export const value=42;" };
  await app.saveResource({ type: "api", scope: "project", target: helper, draft: helperDraft, refactor: "single" });
  assert.equal((await app.readApiGraph("project")).entries.has(helper.path), false);
  assert.deepEqual(await formatApiFiles(directory.fsPath, [helper.path]), [helper.path]);
  const formatted = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(directory, "api", helper.path));
  assert.match(formatted.getText(), /value = 42/);
  await formatted.save();
  const second = await app.saveResource({ type: "api", scope: "project", draft: {
    name: hostTypesDirectory + ".second", content: draft.content.replace("function answer()", "function second()")
  } });
  const moduleFolder = (await app.readApiGraph("project")).target(helper.path, { directory: hostTypesDirectory + "/answer" },
    true, { cleanup: false });
  const move = { from: "api/" + helper.path, to: "api/" + hostTypesDirectory + "/shared/value.ts" };
  const moved = moduleDraft(moduleFolder, {
    files: moduleFolder.files!.map(file => ({ path: file.path, content: file.content.replace("./answer/data.ts", "./shared/value.ts") })),
    moves: [move], deletes: []
  });
  const saved = await app.saveResource({ type: "api", scope: "project", target: moduleFolder, draft: moved, refactor: "modules" });
  assert.equal(saved.path, move.to.slice(4));
  const updated = await app.readApiGraph("project");
  assert.equal(updated.sources.has(helper.path), false);
  assert.deepEqual(updated.callers(saved.path).sort(), [target.path, second.path]);
  console.log("API refactoring passed with the bundled checker, private helper move, editor formatting and namespace import.");
  console.log("Generated types: the workspace commits .dext/api/dext.d.ts, its paths project and the ESM marker; each is regenerated when it drifts, and the project's own MCP tools are typed.");
}

/**
 * The payload the sidebar sends the composer, built from the running workspace.
 *
 * The Webview harness used to be handed a synthetic declaration and a toy module, which
 * is why it stayed green while the real payload left the composer without types: the
 * real declaration and the real API sources are what `addExtraLib` has to accept.
 */
async function composerTypesForTest(): Promise<unknown> {
  const storage = vscode.Uri.file(await mkdtemp(join(tmpdir(), "dext-types-payload-")));
  const app = new DextApplication(undefined, undefined, storage);
  await app.reload();
  return await app.composerTypes();
}

/** Probe after the controls, so parsing can reach them before VS Code serves the CSS. */
async function resourcePaintHostTest(extensionUri: vscode.Uri): Promise<void> {
  const panel = vscode.window.createWebviewPanel("dext.test.paint", "Resource paint", vscode.ViewColumn.Active,
    { enableScripts: true, localResourceRoots: [extensionUri] });
  try {
    const webview = panel.webview;
    const asset = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...parts)).toString();
    type PaintProbe = { initial: number; ready: boolean; interactive: boolean; reduced: boolean };
    const result = new Promise<PaintProbe>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Resource paint probe timed out")), 10000);
      webview.onDidReceiveMessage((message: PaintProbe) => { clearTimeout(timer); resolve(message); });
    });
    const list = renderResourceList({ kind: "api", scope: "project", query: "", entries: [], groups: [] }, {
      scope: "project", availableScopes: ["project", "global"],
      navigation: { canGoBack: false, canGoForward: false, scrollTop: 0 }
    });
    const probe = `<script>
      const api = acquireVsCodeApi();
      const button = document.querySelector('button[data-resource-scope="global"]');
      const initial = button.getAnimations().length;
      const measure = () => {
        if (!document.body.hasAttribute('data-dext-ready')) { requestAnimationFrame(measure); return; }
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || document.body.classList.contains('vscode-reduce-motion');
        const ready = getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)';
        button.classList.add('is-active');
        const interactive = button.getAnimations().some(animation => animation.transitionProperty === 'background-color');
        api.postMessage({ initial, ready, interactive, reduced });
      };
      requestAnimationFrame(measure);
    </script>`;
    webview.html = renderEditorTabHtml(list + probe, asset("media", "editorTabs.css"), webview.cspSource, {
      appearance: { theme: "auto", stylesheetUri: asset("media", "appearance.css"), scriptUri: asset("dist", "webview", "appearance.js") }
    });
    const paint = await result;
    assert.equal(paint.initial, 0, "No native button colors animate on first paint");
    assert.ok(paint.ready, "The inactive scope starts transparent");
    assert.equal(paint.interactive, !paint.reduced, "Selection transitions respect reduced motion after paint");
    console.log("Resources Webview first paint and selection transition passed.");

    // Exercise the lazy bundle and its sibling CSS through real asWebviewUri URLs.
    let guideRequested = false;
    const copied = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("UI Kit did not show a numbered TypeScript editor")), 15000);
      webview.onDidReceiveMessage((message: { type: string; action?: string; code?: string }) => {
        if (message.type === "resourceGalleryAction" && message.action === "guide") guideRequested = message.code === undefined;
        if (message.type !== "resourceGalleryAction" || message.action !== "copy" || typeof message.code !== "string") return;
        clearTimeout(timer);
        resolve(message.code);
      });
    });
    const galleryProbe = `<script>
      function copyExample() {
        const first = document.querySelector('.gallery-code .margin-view-overlays .line-numbers');
        if (first?.textContent !== "1" || first.offsetHeight !== 24) { requestAnimationFrame(copyExample); return; }
        document.querySelector('[data-gallery-action="guide"]').click();
        document.querySelector('[data-gallery-action="copy"]').click();
      }
      requestAnimationFrame(copyExample);
    </script>`;
    webview.html = renderEditorTabHtml(renderGalleryPage({}) + galleryProbe, asset("media", "editorTabs.css"), webview.cspSource, {
      scriptUri: asset("dist", "webview", "apiFlow.js"), galleryUri: asset("dist", "webview", "uiGallery.js"),
      codiconStylesheetUri: asset("dist", "codicons", "codicon.css")
    });
    assert.match(await copied, /ui\.Progress\(/);
    assert.ok(guideRequested, "The guide button sends no editor text.");
    console.log("UI Kit Webview loaded Monaco with line numbers and copied the Progress example.");
  } finally {
    panel.dispose();
  }
}

/** Run the production component with real VS Code resource URLs, CSP and workers. */
async function monacoWebviewHostTest(extensionUri: vscode.Uri, realTypes: unknown, clipboardBaseline: boolean): Promise<void> {
  const require = createRequire(join(extensionUri.fsPath, "package.json"));
  const esbuild = require("esbuild") as typeof Esbuild;
  const directory = await mkdtemp(join(tmpdir(), "dext-monaco-host-"));
  const workspace = vscode.workspace.workspaceFolders![0]!.uri;
  const screenshot = vscode.Uri.joinPath(workspace, ".dext", "api", hostTypesDirectory, "preview 1.png");
  const storage = new DextStorage(vscode.Uri.file(directory));
  // The payload the sidebar sends, verbatim: a synthetic one would not catch what the
  // real declaration and the real API sources do to `addExtraLib`.
  const payloadBase64 = Buffer.from(JSON.stringify(realTypes), "utf8").toString("base64");
  const panel = vscode.window.createWebviewPanel("dext.monaco-test", "Dext editor verification", vscode.ViewColumn.Active, {
    enableScripts: true, localResourceRoots: [workspace, vscode.Uri.file(directory), vscode.Uri.joinPath(extensionUri, "dist")]
  });
  try {
    const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    await vscode.workspace.fs.writeFile(screenshot, pixel);
    // One second of solid blue, 16 x 16 H.264 MP4. Playback needs no network or external decoder.
    const clip = vscode.Uri.joinPath(workspace, ".dext", "api", hostTypesDirectory, "clip.mp4");
    await vscode.workspace.fs.writeFile(clip, Buffer.from("AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAM2bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAmF0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAHZbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAKABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABhG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAURzdGJsAAAAuHN0c2QAAAAAAAAAAQAAAKhhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFExhdmM2My4xLjEwMiBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAALmF2Y0MBQsAK/+EAFmdCwArZHsBEAAADAAQAAAMAKDxImSABAAVoy4PLIAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAAHwAAAAAAAAABhzdHRzAAAAAAAAAAEAAAAFAAAIAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAFAAAAAQAAAChzdHN6AAAAAAAAAAAAAAAFAAAAGAAAAAoAAAAKAAAACQAAAAkAAAAUc3RjbwAAAAAAAAABAAADZgAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjMuMS4xMDIAAAAIZnJlZQAAAEZtZGF0AAAAFGWIhAR8RigADEjHAAFtaOAAIfOAAAAABkGaOAj6gAAAAAZBmlQCPqAAAAAFQZpgEPUAAAAFQZqAP9Q=", "base64"));
    assert.ok((await resolveMarkdownImage(clip.fsPath, storage, panel.webview, true)).uri);
    assert.equal((await resolveMarkdownImage(clip.fsPath, storage, panel.webview)).uri, undefined);
    assert.equal((await resolveMarkdownImage(screenshot.fsPath, storage, panel.webview, true)).uri, undefined);
    const source = screenshot.fsPath.replaceAll("\\", "/");
    const localImage = dextMarkdown().render("![Preview](<" + source + ">)");
    const outside = join(directory, "outside.png");
    await writeFile(outside, pixel);
    assert.equal((await resolveMarkdownImage(outside, storage, panel.webview)).uri, undefined);
    assert.equal((await resolveMarkdownImage("../outside.png", storage, panel.webview)).uri, undefined);
    assert.equal((await resolveMarkdownImage("package.json", storage, panel.webview)).uri, undefined);
    // The editor owns this temporary directory. Keep the esbuild child
    // in memory so it need not write outside the workspace.
    const bundle = await esbuild.build({ write: false, absWorkingDir: extensionUri.fsPath, stdin: { resolveDir: extensionUri.fsPath, contents: `
      import './src/platform/browser/webviewValidation.ts';
      import { DextCodeEditor } from './src/webview/codeEditor.ts';
      import { writeOutputClipboard } from './src/features/conversations/browser/outputClipboard.ts';
      import { dialogUi as ui } from './src/platform/browser/ui/dialogUi.ts';
      import { registerEditor } from './src/platform/browser/ui/interactionControls.ts';
      import { createMonacoField } from './src/webview/codeEditorField.ts';
      import { registerMarkdownImages } from './src/platform/browser/markdownImages.ts';
      import { monaco } from './src/webview/monacoEnvironment.ts';
      import * as composerTypescript from 'monaco-editor/languages/features/typescript/register.js';
      import './media/styles.css';
      const vscode=acquireVsCodeApi();
      registerMarkdownImages(vscode);
      const payloadBase64='${payloadBase64}';
      const check=(condition,label)=>{if(!condition)throw new Error(label);};
      window.addEventListener('error',event=>vscode.postMessage({error:event.message}));
      window.addEventListener('unhandledrejection',event=>vscode.postMessage({error:String(event.reason)}));
      window.addEventListener('securitypolicyviolation',event=>vscode.postMessage({error:'CSP: '+event.violatedDirective+' '+event.blockedURI}));
      (async()=>{
        const preview = document.getElementById('preview');
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Local Markdown preview timed out'));},5000);
          const observer=new MutationObserver(()=>{
            if(preview.querySelector('a > img')?.naturalWidth!==1)return;
            clearTimeout(timer);observer.disconnect();resolve();
          });
          observer.observe(preview,{childList:true,subtree:true});
        });
        preview.remove();
        let workerReplies=0;
        let typesApplied;
        const applyComposerTypes = (payload) => new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Timed out waiting for composer types')), 5000);
          typesApplied = (counts) => {
            if (counts.nodeTypesVersion !== payload.nodeTypesVersion) return;
            clearTimeout(timer);
            typesApplied = undefined;
            resolve();
          };
          window.postMessage({ type: 'dextTypes', ...payload }, '*');
        });
        // Capture the providers the editor registers, so the completion a user sees can
        // be asked for directly instead of inferred from a rendered widget.
        const completionProviders=[];
        let typeRequests=0;
        const registerCompletion=monaco.languages.registerCompletionItemProvider.bind(monaco.languages);
        monaco.languages.registerCompletionItemProvider=(language,...args)=>{
          const disposable=registerCompletion(language,...args);
          const selector=typeof language==='string'?{language}:{...(language||{})};
          const key=typeof language==='string'?language:String(language&&language.scheme||'');
          if(key==='typescript'||key==='dext-input')completionProviders.push({key,selector,provider:args[0]});
          return disposable;
        };
        const editor=new DextCodeEditor({parent:document.getElementById('editor'),
          broker:{request:async()=>({diagnostics:[],completions:[],inputKind:'workflow'}),definition:async()=>undefined},
          clipboard:{write:async()=>true,read:async()=>({text:'',contextAttached:false})},files:{search:async()=>[]},resolveDroppedFiles:async()=>['@scripts/','@src/dropped.ts'],
          requestComposerTypes:()=>{typeRequests++;},reportComposerTypes:(counts)=>typesApplied?.(counts),
          onRun(){},onOpenReference(){},onDiagnosticsChanged(){},onInputKindChanged(){},onError(error){throw error;}});
        check(typeRequests>0,'the composer asks the host for its types: '+typeRequests);
        const getWorker=globalThis.MonacoEnvironment.getWorker;
        globalThis.MonacoEnvironment.getWorker=async(...args)=>{const worker=await getWorker(...args);worker.addEventListener('message',()=>workerReplies++);return worker;};
        const source='agent(input="@src/a.ts#L1,1-L2,2")';editor.setValue(source);
        await new Promise(r=>setTimeout(r,200));
        check(editor.source===source,'source round trip');
        check(document.querySelectorAll('.dext-ref-chip').length===1,'reference rendered');
        editor.removeFileReference('src/a.ts#L1,1-L2,2');editor.view.trigger('test','undo',{});
        check(editor.source===source,'reference undo');
        // The async clipboard API refuses a document that is not focused, and the test
        // window opens behind whatever the user is doing. The paste behavior itself is
        // covered deterministically by test/codeEditorPaste.test.ts, so the Webview only
        // exercises it when this machine's clipboard is actually usable in a test window.
        let previousClipboard=[];
        let clipboardUsable=${clipboardBaseline} && document.hasFocus();
        if(clipboardUsable){
          try {
            // An item the OS exposes with no Web-representable type cannot be read back
            // into a ClipboardItem (the constructor rejects an empty dictionary), so it is
            // left alone rather than failing on whatever the clipboard happened to hold.
            previousClipboard=await Promise.all((await navigator.clipboard.read()).filter(item=>item.types.length>0).map(async item=>new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));
          } catch(error) {
            clipboardUsable=false;console.debug('[dext] Webview clipboard checks skipped: '+String(error));
          }
        }
        if(clipboardUsable){
          let pastedImage;
          const imagePaste=event=>{const item=[...event.clipboardData.items].find(item=>item.kind==='file'&&item.type.startsWith('image/'));if(item){pastedImage=item.getAsFile();event.preventDefault();event.stopPropagation();}};
          document.body.addEventListener('paste',imagePaste,true);
          try {
            editor.setMode("chat");editor.setValue('');editor.focus();
            const answer='| 日期 | 提交 |\\n|---|---|\\n| 2025 | abc |';
            check(await writeOutputClipboard(answer),'Webview can write a rich answer');
            const [copied]=await navigator.clipboard.read();
            check(copied?.types.includes('text/plain')&&copied.types.includes('text/html'),
              'Expected plain and HTML clipboard formats, got '+JSON.stringify(copied?.types));
            const plain=await (await copied.getType('text/plain')).text();
            const rich=await (await copied.getType('text/html')).text();
            const table=new DOMParser().parseFromString(rich,'text/html').querySelector('table');
            check(plain.replaceAll('\\r\\n','\\n')===answer,'Markdown survives a Webview clipboard round trip');
            check(table?.rows[1]?.cells[1]?.textContent==='abc','HTML table survives a Webview clipboard round trip');
            await navigator.clipboard.writeText('@src/pasted.ts');
            document.execCommand('paste');
            await new Promise(r=>setTimeout(r,200));
            // Chromium only completes a paste for a window that is actually in front, and
            // this one opens behind whatever the user is doing. The paste behavior itself is
            // covered deterministically by test/codeEditorPaste.test.ts, so an empty paste
            // is reported as an inconclusive check rather than failing the whole run.
            if(editor.source!=='@src/pasted.ts'){
              clipboardUsable=false;
              console.debug('[dext] Webview paste check inconclusive: '+JSON.stringify(editor.source));
            } else {
              check(document.querySelectorAll('.dext-ref-chip').length===1,'Webview chat paste renders reference');
              editor.view.trigger('test','undo',{});check(editor.source==='','Webview chat paste undo');
              editor.view.trigger('test','redo',{});check(editor.source==='@src/pasted.ts','Webview chat paste redo');
              const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;
              const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
              await navigator.clipboard.write([new ClipboardItem({'image/png':png})]);
              editor.focus();document.execCommand('paste');
              await new Promise(r=>setTimeout(r,200));
              check(pastedImage?.type==='image/png'&&pastedImage.size>0,'Webview image paste reaches the attachment handler');
              check(editor.source==='@src/pasted.ts','image paste does not insert clipboard fallback text');
            }
          } finally {
            document.body.removeEventListener('paste',imagePaste,true);
            // Restoring what the machine's clipboard held is a courtesy, and the async API
            // refuses an unfocused document, so focus first and never fail the run over it.
            try {
              editor.focus();
              if(previousClipboard.length)await navigator.clipboard.write(previousClipboard);else await navigator.clipboard.writeText('');
            } catch(error) {
              console.debug('[dext] clipboard restore skipped: '+String(error));
            }
          }
        }
        // Attachment rendering and Shift-drop need no clipboard at all.
        editor.setValue('');
        editor.insertFileReferences(['@.dext-global/attachments/pasted.png']);
        await new Promise(r=>setTimeout(r,100));
        check(document.querySelectorAll('.dext-ref-chip').length===1,'an attachment response renders an image reference');
        editor.setValue('');
        const transfer=new DataTransfer();transfer.setData('application/vnd.code.uri-list','file:///C:/project/scripts');
        const input=document.querySelector('#editor textarea'),box=input.getBoundingClientRect();
        input.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,shiftKey:true,dataTransfer:transfer,clientX:box.left+2,clientY:box.top+2}));
        await new Promise(r=>setTimeout(r,200));
        check(editor.source==='@scripts/ @src/dropped.ts ','Webview Shift-drop keeps full paths');
        check(document.querySelectorAll('.dext-ref-chip').length===2,'Webview Shift-drop renders root directory and file references');
        editor.setMode("code");
        editor.setValue('alphabet alphabet\\nalp');editor.view.updateOptions({wordBasedSuggestions:'currentDocument'});editor.triggerSuggest();
        for(let i=0;i<60&&!workerReplies;i++)await new Promise(r=>setTimeout(r,100));
        // Traffic is incidental, so the reply is forced when nothing happened on its own:
        // the check is that the bundled worker loads and answers under the Webview CSP.
        if(!workerReplies){
          const probe=await (await composerTypescript.getTypeScriptWorker())(editor.view.getModel().uri.toString());
          await probe.getSyntacticDiagnostics(editor.view.getModel().uri.toString());
          for(let i=0;i<60&&!workerReplies;i++)await new Promise(r=>setTimeout(r,100));
        }
        check(workerReplies>0,'bundled worker replies over real Webview resource URLs');
        // Code mode is plain TypeScript: there is no Dext name completion at all any more,
        // only the notice that the types have not arrived. The provider names the composer's
        // URI scheme *and* the TypeScript language, because the language is the mode: a
        // prompt written in Agent or Chat mode is plain text and must offer nothing.
        const composerProviders=completionProviders.filter(entry=>entry.key==='dext-input');
        check(composerProviders.length===1,
          'the composer registers one completion provider for its own scheme: '+JSON.stringify(completionProviders.map(entry=>entry.key)));
        check(composerProviders[0].selector.language==='typescript',
          'Dext completion is offered in Code mode only: '+JSON.stringify(composerProviders[0].selector));
        const composerProvider=composerProviders[0].provider;
        // Before the host answers, the editor says what is missing instead of answering
        // every name with a silent 'No suggestions.' — the shape a stale bundle takes.
        const emptyModel=editor.view.getModel();
        emptyModel.setValue('ask');
        const withoutTypes=await composerProvider.provideCompletionItems(emptyModel,{lineNumber:1,column:4});
        const withoutList=(Array.isArray(withoutTypes)?withoutTypes:withoutTypes?.suggestions)??[];
        check(withoutList.some(item=>String(item.label)==='Dext types not loaded'),
          'an editor without types says so: '+JSON.stringify(withoutList.map(item=>item.label)));
        // The same payload the sidebar sends, decoded from base64 so nothing in the real
        // declaration or API sources can break this script.
        const realTypes=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payloadBase64),character=>character.charCodeAt(0))));
        await applyComposerTypes({ ...realTypes, nodeTypesVersion: 1 });
        const realModel=editor.view.getModel();
        // An export the declaration really has is offered with the import that binds it:
        // Monaco's worker completes without includeCompletionsForModuleExports, so
        // without this the API a user typed would be nothing at all.
        realModel.setValue('ask');
        const realItems=await composerProvider.provideCompletionItems(realModel,{lineNumber:1,column:4});
        const realList=(Array.isArray(realItems)?realItems:realItems?.suggestions)??[];
        const builtin=realList.find(item=>String(item.label)==='ask');
        check(!!builtin,'an unimported built-in is offered: '+JSON.stringify(realList.map(item=>item.label)));
        check((builtin.additionalTextEdits??[]).some(edit=>String(edit.text).includes('import { ask } from "dext";')),
          'the item writes the built-in import: '+JSON.stringify(builtin.additionalTextEdits));
        // The workspace's own API module is offered the same way, from its real exports.
        realModel.setValue('hostT');
        const realApi=await composerProvider.provideCompletionItems(realModel,{lineNumber:1,column:6});
        const realApiList=(Array.isArray(realApi)?realApi:realApi?.suggestions)??[];
        const api=realApiList.find(item=>String(item.label)==='hostTypesCommit');
        check(!!api,'an unimported API export is offered: '+JSON.stringify(realApiList.map(item=>item.label)));
        check((api.additionalTextEdits??[]).some(edit=>String(edit.text).includes(${JSON.stringify(`import { hostTypesCommit } from "${hostTypesSpecifier}";`)})),
          'the item writes the API import: '+JSON.stringify(api.additionalTextEdits));
        // Neither a directory nor a qualified .dx call is a symbol, so both stay empty.
        for(const typed of ${JSON.stringify([hostTypesDirectory, hostTypesDirectory + "."])}){
          realModel.setValue(typed);
          const items=await composerProvider.provideCompletionItems(realModel,{lineNumber:1,column:typed.length+1});
          const list=(Array.isArray(items)?items:items?.suggestions)??[];
          check(list.length===0,'only real exports are offered, not "'+typed+'": '+JSON.stringify(list.map(item=>item.label)));
        }
        // A Node built-in is an ordinary import in the kernel, and the workspace's own
        // @types/node travels with this payload: without it, node:fs/promises was the
        // one 'Cannot find module' the composer could not resolve, and Run stayed off.
        realModel.setValue('import { readFile } from "node:fs/promises";\\nvoid readFile;\\n');
        const nodeWorker=await (await composerTypescript.getTypeScriptWorker())(realModel.uri.toString());
        let nodeDiagnostics=[];
        for(let i=0;i<25;i++){
          nodeDiagnostics=await nodeWorker.getSemanticDiagnostics(realModel.uri.toString());
          if(!nodeDiagnostics.some(diagnostic=>/Cannot find module/.test(String(diagnostic.messageText))))break;
          await new Promise(r=>setTimeout(r,200));
        }
        check(!nodeDiagnostics.some(diagnostic=>/Cannot find module/.test(String(diagnostic.messageText))),
          'composer resolves node: built-ins: '+JSON.stringify(nodeDiagnostics.map(diagnostic=>diagnostic.messageText)));
        // The composer resolves the workspace's own API modules: the host sends the
        // sources as virtual files plus the project's own 'dext/api/*' mapping, and the
        // completion for those modules is Monaco's own TypeScript service.
        await applyComposerTypes({declaration:'declare module "dext" { export const ask: (options: { input: string }) => Promise<unknown>; }',
          nodeTypesVersion: 1,
          apiPaths:['./api/*.ts','./api/*.mts','./api/*/index.ts'],
          modules:[{path:'api/git/commit.ts',specifier:'dext/api/git/commit',content:'export async function commit(input?: string): Promise<string> { return input ?? ""; }'}]});
        editor.setValue([
          'import { commit } from "dext/api/git/commit";',
          'import { readFile } from "node:fs/promises";',
          'void commit; void readFile;'
        ].join(String.fromCharCode(10)));
        const typeScriptWorker=await (await composerTypescript.getTypeScriptWorker())(editor.view.getModel().uri.toString());
        const unresolved=await typeScriptWorker.getSemanticDiagnostics(editor.view.getModel().uri.toString());
        check(!unresolved.some(diagnostic=>/Cannot find module/.test(String(diagnostic.messageText))),
          'composer resolves updated APIs and retained Node types: '+JSON.stringify(unresolved.map(diagnostic=>diagnostic.messageText)));
        // The import's own completion is TypeScript's: the module's export is offered
        // while the braces are open, which is what "code mode is plain TypeScript" means.
        const importModel=editor.view.getModel();
        importModel.setValue('import {  } from "dext/api/git/commit";');
        await new Promise(r=>setTimeout(r,300));
        const importItems=await typeScriptWorker.getCompletionsAtPosition(importModel.uri.toString(),10);
        const importNames=(importItems?.entries??[]).map(entry=>entry.name);
        check(importNames.includes('commit'),
          'TypeScript completes the import from the API module: '+JSON.stringify(importNames.slice(0,12)));
        // Chat and Code differ by language, and Code really is TypeScript: the state that
        // left a Code badge over a plain-text model is what silenced the editor before.
        editor.setMode('chat');
        check(importModel.getLanguageId()==='plaintext','chat mode is plain text: '+importModel.getLanguageId());
        editor.setMode('code');
        check(importModel.getLanguageId()==='typescript','code mode is TypeScript: '+importModel.getLanguageId());
        // Give the marker a real range. Monaco paints decorations on a later frame,
        // which can be throttled when the host window is in the background.
        editor.setValue('123;');
        const markerRoot=editor.view.getDomNode();
        const rendered=new Promise((resolve,reject)=>{
          const observer=new MutationObserver(()=>{
            const marker=markerRoot.querySelector('.squiggly-error');
            if(!marker)return;
            observer.disconnect();clearTimeout(timer);resolve(marker);
          });
          const timer=setTimeout(()=>{
            observer.disconnect();reject(new Error('Monaco did not paint the diagnostic marker'));
          },5000);
          observer.observe(markerRoot,{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
        });
        monaco.editor.setModelMarkers(editor.view.getModel(),'host-test',[{severity:monaco.MarkerSeverity.Error,message:'Host diagnostic',startLineNumber:1,startColumn:1,endLineNumber:1,endColumn:4}]);
        const squiggle=await rendered;
        check(getComputedStyle(squiggle).backgroundImage.includes('data:image/svg+xml'),'native diagnostic image renders under Webview CSP');
        registerEditor(createMonacoField);
        const models = monaco.editor.getModels().length;
        const dialog = ui.open(ui.Dialog({title:"Preview",children:[
          ui.Image({src:${JSON.stringify(source)},alt:"Pixel"}),
          ui.Video({src:${JSON.stringify(clip.fsPath)},label:"Preview clip"}),
          ui.Canvas({width:24,height:16,label:"Plot",shapes:[{type:"rect",x:0,y:0,width:24,height:16,color:"#0088ff"}]}),
          ui.Editor({mode:"code",name:"snippet",label:"Source",language:"javascript",defaultValue:"const before = true;"})
        ]}), {onAction:async () => "submit"});
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const until = async (check, message) => {
          const deadline = Date.now()+6000;
          while(!check()) {
            if(Date.now()>deadline)throw new Error(message+" "+dialog.element.innerText.slice(0,200));
            await frame();
          }
        };
        const find = selector => dialog.element.querySelector(selector);
        await until(()=>find("dext-ui-media img")?.naturalWidth===1,"Image failed");
        find("dext-ui-media[data-kind=Video]").scrollIntoView({block:"center"});
        await until(()=>find("video")?.readyState>=1,"Video metadata failed, support: " +
          ["video/webm; codecs=vp8","video/mp4; codecs=avc1.42E01E"].map(type=>document.createElement("video").canPlayType(type)).join(","));
        const video = find("video");
        check(video.controls && video.paused && video.videoWidth===16,"Media controls and no autoplay");
        video.muted=true;
        await video.play();
        await until(()=>video.currentTime>0,"Video playback failed");
        find("dext-ui-canvas").scrollIntoView({block:"center"});
        await until(()=>find("dext-ui-canvas canvas"),"Canvas failed");
        check(find("dext-ui-canvas canvas").getContext("2d").getImageData(2,2,1,1).data[2]===255,"Canvas pixels");
        const field = monaco.editor.getEditors().find(item=>dialog.element.contains(item.getDomNode()));
        check(field?.getValue()==="const before = true;","Monaco field initialized");
        dialog.setValues({snippet:"updated"});
        check(field.getValue()==="updated","Monaco update in place");
        field.setValue("中文@src/a.ts");
        find(".interaction-primary").click();
        const answer = await dialog.closed;
        check(answer?.values.snippet==="中文@src/a.ts" && !dialog.element.open,"Literal code submitted");
        await until(()=>!dialog.element.isConnected,"Closed dialog was not removed");
        check(video.paused && monaco.editor.getModels().length===models,"Media and editor released");
        editor.destroy();vscode.postMessage({passed:true,workerReplies,clipboardUsable});
      })().catch(error=>vscode.postMessage({error:String(error.stack||error)}));
    ` }, bundle: true, outdir: directory, entryNames: "check", format: "iife", platform: "browser", loader: { ".ttf": "file" }, logLevel: "silent" });
    for (const file of bundle.outputFiles) await writeFile(file.path, file.contents);
    const asset = (path: vscode.Uri) => panel.webview.asWebviewUri(path).toString();
    const result = new Promise<{ passed?: boolean; error?: string; clipboardUsable?: boolean }>((resolve, reject) => {
      const timer = setTimeout(() => { listener.dispose(); reject(new Error("Monaco Webview verification timed out")); }, 30000);
      const listener = panel.webview.onDidReceiveMessage((message: { passed?: boolean; error?: string; clipboardUsable?: boolean }) => {
        const request = markdownImageRequestSchema.safeParse(message);
        if (request.success) {
          void resolveMarkdownImage(request.data.source, storage, panel.webview, request.data.video).then(result => panel.webview.postMessage(result));
          return;
        }
        if (message.passed || message.error) { clearTimeout(timer); listener.dispose(); resolve(message); }
      });
    });
    panel.webview.html = `<!doctype html><html><head>
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src blob:; img-src ${panel.webview.cspSource} https: data:; script-src 'nonce-monaco-test'; style-src ${panel.webview.cspSource} 'unsafe-inline'; font-src ${panel.webview.cspSource}; connect-src ${panel.webview.cspSource}; worker-src blob:;">
      <meta name="dext-editor-worker" content="${asset(vscode.Uri.joinPath(extensionUri, "dist", "webview", "editor.worker.js"))}">
      <link rel="stylesheet" href="${asset(vscode.Uri.file(join(directory, "check.css")))}"></head>
      <body><div id="preview">${localImage}</div><div id="editor" class="code-editor" style="width:320px;height:280px"></div><script nonce="monaco-test" src="${asset(vscode.Uri.file(join(directory, "check.js")))}"></script></body></html>`;
    const outcome = await result;
    assert.equal(outcome.error, undefined, outcome.error);
    assert.equal(outcome.passed, true, "Monaco runs inside an actual VS Code Webview");
    const clipboard = !clipboardBaseline ? "skipped: OS clipboard unavailable"
      : outcome.clipboardUsable === false ? "skipped: Webview clipboard unavailable" : "ran";
    console.log(`Monaco Webview verification passed (clipboard paste checks ${clipboard}).`);
    panel.dispose();
  } finally {
    panel.dispose();
    assert.ok(directory.startsWith(join(tmpdir(), "dext-monaco-host-")));
    await rm(directory, { recursive: true, force: true });
  }
}

async function terminalSelectionTest(): Promise<void> {
  const output = new vscode.EventEmitter<string>();
  const text = "Dext terminal selection";
  const terminal = vscode.window.createTerminal({
    name: "Dext selection test",
    pty: { onDidWrite: output.event, open: () => output.fire(text), close: () => {} }
  });
  try {
    terminal.show();
    await eventually(async () => {
      if (vscode.window.activeTerminal !== terminal) return false;
      await vscode.commands.executeCommand("workbench.action.terminal.selectAll");
      await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
      return (await vscode.env.clipboard.readText()).trim() === text;
    }, "selected output in the test terminal");
    await vscode.env.clipboard.writeText("previous clipboard");
    assert.equal((await terminalSelection("add")).trim(), text);
    assert.equal(await vscode.env.clipboard.readText(), "previous clipboard");
  } finally {
    terminal.dispose();
    output.dispose();
  }
}

async function eventually(check: () => Promise<boolean>, description: string): Promise<void> {
  const deadline = performance.now() + 45_000;
  while (performance.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Timed out: ${description}`);
}

/**
 * Verifies the migrated editor tabs against a real VS Code window: the Resources directory opens as a
 * webview tab, reopening reuses the page, closing releases it, and retired Review UI is absent from the bundle.
 */
async function verifyEditorTabs(): Promise<void> {
  const commands = await vscode.commands.getCommands(true);
  for (const command of ["dext.viewResources", "dext.editResource"]) {
    assert.ok(commands.includes(command), `${command} is registered.`);
  }
  assert.ok(!commands.includes("dext.viewApis"), "The merged Resources tab replaced dext.viewApis.");
  const group = vscode.window.tabGroups.activeTabGroup;
  const before = group.tabs.length;
  const openAndAwait = async (command: string, viewTypeSuffix: string): Promise<vscode.Tab> => {
    await vscode.commands.executeCommand(command);
    const deadline = performance.now() + 15_000;
    while (performance.now() < deadline) {
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
      if (tab?.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(viewTypeSuffix)) return tab;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`${command} did not open a ${viewTypeSuffix} webview tab.`);
  };
  const resources = await openAndAwait("dext.viewResources", "dext.globalResources");
  assert.equal(resources.label, "Dext Resources", "The Resources directory opens as its own tab.");
  const resourceCount = vscode.window.tabGroups.activeTabGroup.tabs.length;
  // Reopening the same target must reveal the existing page instead of creating a second one.
  await vscode.commands.executeCommand("dext.viewResources");
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(vscode.window.tabGroups.activeTabGroup.tabs.length, resourceCount, "Reopening Resources reuses the open page.");
  assert.equal(
    vscode.window.tabGroups.activeTabGroup.tabs.length,
    before + 1,
    "Resources contributes exactly one tab."
  );
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(vscode.window.tabGroups.activeTabGroup.tabs.length, before, "Closing the migrated tab releases it.");
  // Retired Review UI must not remain in the packaged conversation bundle.
  const bundle = await readFile(join(vscode.extensions.getExtension("blooddot.dext")!.extensionPath, "dist", "webview", "main.js"), "utf8");
  for (const marker of ["data-turn-review", "data-plan-review", "data-adopt-suggestion", "adoptKnowledgeSuggestion"]) {
    assert.ok(!bundle.includes(marker), `The packaged conversation bundle excludes '${marker}'.`);
  }
  console.log("Editor tabs: the Resources page with its Project, Global and Dext scopes opens, reuses, and closes in a live VS Code window.");
}

async function userDataPlanTest(): Promise<void> {
  // Dext's plans live in the user data directory, which VS Code opens as
  // `vscode-userdata:`. The chip must name the file, not a copy of its text.
  const plans = join(process.env.APPDATA ?? "", "Code", "User", "globalStorage", "blooddot.dext", "plans", "20261111-174745-5.plan.md");
  const fileUri = vscode.Uri.file(plans);
  const planUri = vscode.Uri.parse(`vscode-userdata:${fileUri.path}`, true);
  const document = await vscode.workspace.openTextDocument(planUri);
  assert.equal(document.uri.scheme, "vscode-userdata", "A plan opens through the user data file system.");
  const planEditor = await vscode.window.showTextDocument(document);
  planEditor.selection = new vscode.Selection(0, 0, 0, 4);
  const target: SelectionTarget = {
    uri: document.uri.toString(),
    version: document.version,
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } }
  };
  const expectedRange = `${fileUri.toString()}#L1,1-L1,5`;
  assert.deepEqual(
    attachmentFileReference(await selectionAttachment(target)),
    { payload: expectedRange, expression: `@${expectedRange}` },
    "A user-data selection chips the file it names, with its range."
  );
  assert.deepEqual(
    await fileAttachment(planUri),
    { payload: fileUri.toString(), expression: `@${fileUri.toString()}` },
    "A user-data file chips the file it names."
  );
  const attachments = vscode.Uri.joinPath(vscode.Uri.file(join(process.env.APPDATA ?? "", "Code", "User", "globalStorage", "blooddot.dext")), "attachments");
  const list = async () => {
    try { return (await vscode.workspace.fs.readDirectory(attachments)).map(([name]) => name); }
    catch { return [] as string[]; }
  };
  const before = await list();
  await vscode.commands.executeCommand("dext.addFileToChat", planUri);
  await vscode.commands.executeCommand("dext.addSelectionToChat", target);
  assert.deepEqual(
    (await list()).filter((name) => !before.includes(name)),
    [],
    "Add to Dext stores no copy of a file that already has a path."
  );

  // A chip names the `file:` path while the plan tab is `vscode-userdata:`:
  // clicking it must reveal that tab at the chip's range, not add a second tab.
  const planTabs = () => vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.fsPath === fileUri.fsPath).length;
  planEditor.selection = new vscode.Selection(2, 0, 2, 0);
  const tabsBefore = planTabs();
  await openDextFileReference(expectedRange, { uriForReference: () => undefined } as unknown as DextStorage);
  const active = vscode.window.activeTextEditor;
  assert.equal(active?.document.uri.toString(), document.uri.toString(), "A chip reveals the tab the plan already has.");
  assert.equal(planTabs(), tabsBefore, "A chip adds no second tab for one file.");
  assert.deepEqual(
    active && [active.selection.start.line, active.selection.start.character, active.selection.end.line, active.selection.end.character],
    [0, 0, 0, 4],
    "A chip selects the range it names."
  );
  // Pasting a copied chip must give that chip back, commas intact: `Uri.toString`
  // percent-encodes a `#L..` fragment to `%2C`, which no chip parser accepts.
  const pastedChip = await clipboardFileReferences(`@${expectedRange}`);
  assert.deepEqual(pastedChip, [{ payload: expectedRange, expression: `@${expectedRange}` }], "A chip token pastes back as the same chip.");
}
