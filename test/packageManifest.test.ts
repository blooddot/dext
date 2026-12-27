import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OUTPUT_LANGUAGES } from "../src/features/agents/domain/outputLanguage.js";

interface PackageManifest {
  activationEvents?: string[];
  contributes?: {
    commands?: Array<{ command?: string; title?: string }>;
    menus?: Record<string, Array<{ command?: string; when?: string; group?: string }>>;
    keybindings?: Array<{ command?: string; key?: string; mac?: string; when?: string }>;
    configurationDefaults?: Record<string, unknown>;
    configuration?: {
      properties?: Record<string, {
        type?: string;
        scope?: string;
        default?: unknown;
        enum?: string[];
        minimum?: number;
        maximum?: number;
        description?: string;
        markdownDescription?: string;
        markdownDeprecationMessage?: string;
        enumDescriptions?: string[];
        properties?: Record<string, {
          type?: string;
          default?: unknown;
          enum?: string[];
          description?: string;
          enumDescriptions?: string[];
        }>;
      }>;
    };
  };
}

async function manifest(): Promise<PackageManifest> {
  return JSON.parse(await readFile(resolve("package.json"), "utf8")) as PackageManifest;
}

describe("Dext package manifest", () => {
  it("offers a direct action in the diff editor and keeps the batch picker separate", async () => {
    const { menus } = (await manifest()).contributes!;
    expect(menus?.["comments/comment/context"]).toEqual([
      { command: "dext.review.insert", when: "comment == dextDraft", group: "inline@1" },
      { command: "dext.review.save", when: "comment == dextDraft", group: "inline@2" },
      { command: "dext.review.cancel", when: "comment == dextDraft", group: "inline@3" }
    ]);
    expect(menus?.["comments/commentThread/title"]?.map(item => item.command))
      .toEqual(["dext.review.insert", "dext.review.edit", "dext.review.remove"]);
    expect(menus?.commandPalette).toContainEqual({ command: "dext.review.collect", when: "dext.hasReviewComments" });
  });

  it("copies file paths only in resource views or file editors without a selection", async () => {
    const value = await manifest();
    const bindings = value.contributes?.keybindings?.filter((item) => item.command === "copyFilePath");
    // Open Editors and the editor tab area have no copy shortcut of their own,
    // so the path text replaces nothing there. An editor tab that is a webview
    // panel does have one: VS Code forwards its Ctrl+C to the workbench, so
    // claiming it here would copy the virtual `webview-panel:` path instead of
    // the user's selection.
    expect(bindings).toEqual([
      {
        command: "copyFilePath", key: "ctrl+c", mac: "cmd+c",
        when: "config.dext.copyFilePathOnCopy && !editorHoverVisible && !inputFocus && !filesExplorerFocus && (openEditorsFocus || (editorAreaFocus && resourceScheme != untitled && resourceScheme != webview-panel))"
      }
    ]);
    // The two copies VS Code owns: an Explorer copy keeps its file list, so the
    // files stay pasteable, and a file editor with nothing selected keeps its
    // copy-line behavior. Both only hand the paths to Dext.
    expect(value.contributes?.keybindings).toContainEqual({
      command: "dext.copyFilePathWithFiles", key: "ctrl+c", mac: "cmd+c",
      when: "config.dext.copyFilePathOnCopy && !editorHoverVisible && !inputFocus && filesExplorerFocus"
    });
    expect(value.contributes?.keybindings).toContainEqual({
      command: "dext.copyFilePathWithLine", key: "ctrl+c", mac: "cmd+c",
      when: "config.dext.copyFilePathOnCopy && !editorHoverVisible && editorTextFocus && !editorHasSelection && resourceScheme != untitled"
    });
    expect(value.contributes?.configuration?.properties?.["dext.copyFilePathOnCopy"])
      .toMatchObject({ type: "boolean", default: true });
  });

  it("captures normal editor copy only for nonempty single selections when enabled", async () => {
    const value = await manifest();
    expect(value.contributes?.commands).toEqual(expect.arrayContaining([
      expect.objectContaining({ command: "dext.copySelectionWithContext" }),
      expect.objectContaining({ command: "dext.copyTerminalSelectionWithContext" })
    ]));
    // A multi-cursor copy never reaches Dext: VS Code joins every selection, and
    // Dext can only stage one range.
    expect(value.contributes?.keybindings).toContainEqual({
      command: "dext.copySelectionWithContext",
      key: "ctrl+c",
      mac: "cmd+c",
      when: "editorTextFocus && editorHasSelection && !editorHasMultipleSelections && config.dext.captureSelectionOnCopy"
    });
    // Ctrl+Shift+C (Cmd+C on macOS) is VS Code's own terminal copy; taking it
    // over would instead send the key to the shell, so the command that runs in
    // a terminal has to be one the terminal skips the shell for.
    expect(value.contributes?.keybindings).toContainEqual({
      command: "dext.copyTerminalSelectionWithContext",
      key: "ctrl+shift+c",
      mac: "cmd+c",
      when: "terminalFocus && terminalTextSelected && config.dext.captureSelectionOnCopy"
    });
    expect(value.contributes?.keybindings?.filter((item) => item.command === "dext.copyTerminalSelectionWithContext"))
      .toHaveLength(1);
    expect(value.contributes?.configurationDefaults?.["terminal.integrated.commandsToSkipShell"])
      .toEqual(["dext.copyTerminalSelectionWithContext"]);
  });

  it("offers Add to Dext in the terminal toolbar and context menu only with selected text", async () => {
    const { commands, menus } = (await manifest()).contributes!;
    const command = "dext.addTerminalSelectionToChat";
    expect(commands).toContainEqual(expect.objectContaining({ command, title: "Add to Dext" }));
    expect(menus?.["terminal/context"]).toContainEqual({ command, when: "terminalTextSelected", group: "3_edit@1.5" });
    expect(menus?.["view/title"]).toContainEqual({ command, when: "view == terminal && terminalTextSelected", group: "navigation@1" });
    expect(menus?.commandPalette).toContainEqual({ command, when: "false" });
  });

  it("binds the everyday conversation commands and scopes stop to a running turn", async () => {
    const keybindings = (await manifest()).contributes?.keybindings ?? [];
    expect(keybindings).toContainEqual({ command: "dext.focus", key: "ctrl+alt+d", mac: "cmd+alt+d" });
    expect(keybindings)
      .toContainEqual({ command: "dext.newConversation", key: "ctrl+alt+n", mac: "cmd+alt+n" });
    // Stop only claims its chord while a turn is running, so it cannot shadow
    // an editor binding the rest of the time.
    expect(keybindings).toContainEqual({
      command: "dext.stopExecution",
      key: "ctrl+alt+.",
      mac: "cmd+alt+.",
      when: "dext.running"
    });
    expect((await manifest()).contributes?.commands)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ command: "dext.stopExecution", title: "Dext: Stop Execution" })
      ]));
  });

  it("labels the Explorer command for both files and directories", async () => {
    const value = await manifest();
    expect(value.contributes?.commands).toContainEqual(
      expect.objectContaining({ command: "dext.addFileToChat", title: "Add to Dext" })
    );
    expect(value.contributes?.commands).toContainEqual(
      expect.objectContaining({ command: "dext.addSelectionToChat", title: "Add to Dext" })
    );
    expect(value.contributes?.configuration?.properties?.["dext.selectionActions.enabled"])
      .toMatchObject({ type: "boolean", default: true });
    expect(value.contributes?.menus?.["explorer/context"]).toContainEqual({
      command: "dext.addFileToChat",
      when: "resourceScheme != untitled",
      group: "dext@1"
    });
  });

  it("enables selection capture by default and explains the native-copy fallback", async () => {
    const setting = (await manifest()).contributes?.configuration?.properties?.["dext.captureSelectionOnCopy"];
    expect(setting).toMatchObject({ type: "boolean", default: true });
    expect(setting?.description).toContain("exact selected text");
    expect(setting?.description).toContain("native copy behavior");
  });

  it("carries the whole sidebar toolbar in the view title bar", async () => {
    const actions = (await manifest()).contributes?.menus?.["view/title"] ?? [];
    expect(actions).toContainEqual({
      command: "dext.workspaceTrustedStatus",
      when: "view == dext.sidebar && dext.workspaceTrusted",
      group: "navigation@0"
    });
    expect(actions).toContainEqual({
      command: "dext.workspaceUntrustedStatus",
      when: "view == dext.sidebar && !dext.workspaceTrusted",
      group: "navigation@0"
    });
    // The most used actions come first so VS Code keeps them out of the
    // overflow menu as the sidebar narrows.
    expect(actions
      .filter((action) => action.when === "view == dext.sidebar")
      .map((action) => [action.command, action.group])
    ).toEqual([
      ["dext.newConversation", "navigation@1"],
      ["dext.openHistory", "navigation@2"],
      ["dext.viewResources", "navigation@3"],
      ["dext.chooseAppearance", "navigation@4"]
    ]);
    // Reloading APIs belongs with the API list it refreshes, and History is the
    // single place that reopens a past conversation.
    expect(actions.map((action) => action.command)).not.toContain("dext.reloadMethods");
    expect(actions.map((action) => action.command)).not.toContain("dext.showConversations");
    expect((await manifest()).contributes?.commands)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ command: "dext.reloadMethods" })
      ]));
  });

  it("drives conversation actions from the History webview context menu", async () => {
    const value = await manifest();
    const menu = value.contributes?.menus?.["webview/context"] ?? [];
    const palette = value.contributes?.menus?.commandPalette ?? [];
    expect(menu.find(item => item.command === "dext.addOutputToChat")?.when)
      .toBe("(webviewId == 'dext.sidebar' || webviewId == 'dext.history') && dextOutputSelection");
    expect(menu.filter((item) => item.when?.includes("webviewSection == 'turn'")).map((item) => item.command))
      .toEqual(["dext.history.forkFromTurn", "dext.history.copyTurnInput", "dext.history.copyTurn", "dext.history.addTurnToDext", "dext.history.deleteTurn"]);
    for (const command of [
      "dext.history.continueConversation",
      "dext.history.forkConversation",
      "dext.history.copyConversation",
      "dext.history.addConversationToDext",
      "dext.history.deleteConversation"
    ]) {
      const item = menu.find((entry) => entry.command === command);
      expect(item?.when).toContain("webviewId == 'dext.history'");
      expect(item?.when).toContain("webviewSection == 'session'");
      expect(item?.when).not.toContain("webviewSection == 'turn'");
    }
    expect(menu.find((item) => item.command === "dext.history.renameConversation")?.when)
      .toBe("webviewId == 'dext.history' && webviewSection == 'session'");
    // Every one of them needs the right-clicked element to supply its target.
    for (const item of menu) {
      expect(palette).toContainEqual({ command: item.command, when: "false" });
    }
  });

  it("toggles the favorites filter from the panel title bar", async () => {
    const menu = (await manifest()).contributes?.menus?.["editor/title"] ?? [];
    const entry = (command: string): string | undefined => menu.find((item) => item.command === command)?.when;
    // Only one half of each pair is ever visible, so the button always offers
    // the state the panel is not already in.
    expect(entry("dext.history.showFavoritesOnly"))
      .toBe("activeWebviewPanelId == 'dext.history' && !dext.historyFavoritesOnly");
    expect(entry("dext.history.showAllConversations"))
      .toBe("activeWebviewPanelId == 'dext.history' && dext.historyFavoritesOnly");
  });

  it("pins conversation tabs and favorites history entries from their context menus", async () => {
    const menu = (await manifest()).contributes?.menus?.["webview/context"] ?? [];
    const entry = (command: string): string | undefined => menu.find((item) => item.command === command)?.when;
    expect(entry("dext.tab.pinConversation"))
      .toBe("webviewId == 'dext.sidebar' && webviewSection == 'conversationTab' && !dextTabPinned");
    expect(entry("dext.tab.unpinConversation"))
      .toBe("webviewId == 'dext.sidebar' && webviewSection == 'conversationTab' && dextTabPinned");
    expect(entry("dext.tab.closeConversation"))
      .toBe("webviewId == 'dext.sidebar' && webviewSection == 'conversationTab'");
    expect(entry("dext.history.addFavorite")).toContain("&& !dextFavorite");
    expect(entry("dext.history.removeFavorite")).toContain("&& dextFavorite");
  });

  it("offers rename from both the conversation tab and the History entry", async () => {
    const value = await manifest();
    const menu = value.contributes?.menus?.["webview/context"] ?? [];
    const titles = new Map((value.contributes?.commands ?? []).map((item) => [item.command, item.title]));
    expect(menu.find((item) => item.command === "dext.tab.renameConversation")?.when)
      .toBe("webviewId == 'dext.sidebar' && webviewSection == 'conversationTab'");
    expect(menu.find((item) => item.command === "dext.history.renameConversation")?.when)
      .toContain("webviewId == 'dext.history'");
    expect(titles.get("dext.tab.renameConversation")).toBe("Rename");
    expect(titles.get("dext.history.renameConversation")).toBe("Rename Conversation");
  });

  it("does not contribute retired inline completion settings or commands", async () => {
    const value = await manifest();
    const properties = value.contributes?.configuration?.properties ?? {};
    expect(Object.keys(properties).filter((key) => key === "dext.completion" || key.startsWith("dext.completion."))).toEqual([]);
    const retired = /completion/i;
    expect((value.contributes?.commands ?? []).filter((item) => retired.test(item.command ?? ""))).toEqual([]);
    expect((value.contributes?.menus?.commandPalette ?? []).filter((item) => retired.test(item.command ?? ""))).toEqual([]);
  });

  it("hides the commands that only exist for a keybinding or a duplicate of one", async () => {
    const value = await manifest();
    const hidden = new Set(
      (value.contributes?.menus?.commandPalette ?? [])
        .filter((item) => item.when === "false")
        .map((item) => item.command)
    );
    // Nobody opens the palette to ask for a suggestion inside a box the palette
    // is currently covering. These exist for alt+/ and the parameter hint chord.
    expect(hidden).toContain("dext.triggerSuggest");
    expect(hidden).toContain("dext.triggerParameterHints");
    // Explorer Copy Path is a shortcut, not a command anyone looks up: it only
    // makes sense while a file is selected in the Explorer.
    expect(hidden).toContain("dext.copyFilePathWithFiles");
    expect(hidden).toContain("dext.copyFilePathWithLine");
    // The view contributes an automatic focus command whose generated title has
    // a gap where the unnamed view should be. `dext.focus` does the same thing
    // and then puts the cursor in the input.
    expect(hidden).toContain("dext.sidebar.focus");
    expect((value.contributes?.commands ?? []).map((item) => item.command)).toContain("dext.focus");
  });

  it("exposes every timeout that can cut a turn off", async () => {
    const properties = (await manifest()).contributes?.configuration?.properties ?? {};
    expect(properties["dext.agent.timeoutMs"]).toMatchObject({ type: "integer", default: 0, minimum: 0 });
    expect(properties["dext.agent.idleTimeoutMs"]).toMatchObject({ type: "integer", default: 600000, minimum: 0 });
    expect(properties["dext.terminal.defaultTimeoutMs"])
      .toMatchObject({ type: "integer", default: 120000, minimum: 1000, maximum: 600000 });
    // The terminal ceiling stays a ceiling, so the setting cannot be used to
    // let a runaway command live longer than Dext allows.
    expect(properties["dext.terminal.defaultTimeoutMs"]?.description).toContain("600000");
    // Settings are English only, by convention for this manifest. Every piece of
    // prose counts, not just `description`.
    for (const [name, property] of Object.entries(properties)) {
      expect(JSON.stringify({ name, property })).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it("offers a window-scoped interaction language dropdown", async () => {
    const properties = (await manifest()).contributes?.configuration?.properties ?? {};
    const setting = properties["dext.outputLanguage"];
    expect(setting).toMatchObject({ type: "string", scope: "window", default: "native" });
    expect(setting?.enum).toEqual([...OUTPUT_LANGUAGES]);
    // VS Code renders one description per option, and every option needs one.
    expect(setting?.enumDescriptions).toHaveLength(OUTPUT_LANGUAGES.length);
    expect(setting?.enumDescriptions?.[1]).toContain("operating system language");
    expect(setting?.description).toContain("Auto follows the operating system language");
    expect(setting?.description).toContain("workspace handbook");
    expect(setting?.description).toContain("workspace value overrides");
    expect(setting?.description).toContain("next turn");
  });

  it("exposes the layout and history limits the UI reads at runtime", async () => {
    const properties = (await manifest()).contributes?.configuration?.properties ?? {};
    expect(properties["dext.storage.location"]).toMatchObject({ type: "string", default: "global" });
    expect(properties["dext.storage.location"]?.enum).toEqual(["global", "workspace"]);
    expect(properties["dext.attachments.maxFiles"]).toMatchObject({ type: "integer", default: 200, minimum: 1, maximum: 1000 });
    expect(properties["dext.attachments.maxFiles"]?.description).toContain("oldest");
    expect(properties["dext.attachments.maxBytes"])
      .toMatchObject({ type: "integer", default: 5 * 1024 * 1024, minimum: 64 * 1024, maximum: 50 * 1024 * 1024 });
    expect(properties["dext.attachments.maxBytes"]?.description).toContain("Workspace @file references are not size-limited");
    expect(properties["dext.submitOnEnter"]).toMatchObject({ type: "boolean", default: true });
    expect(properties["dext.submitOnEnter"]?.description).toContain("Shift+Enter");
    expect(properties).not.toHaveProperty("dext.diff.defaultView");
    expect(properties["dext.history.maxTurns"]).toMatchObject({ type: "integer", default: 0, minimum: 0 });
    expect(properties["dext.history.maxTurns"]?.description).toContain("0 keeps every turn");
    expect(properties["dext.history.maxOutputLength"]).toMatchObject({ type: "integer", default: 64000 });
    // Dispatch concurrency has a ceiling because each call can start its own process.
    const concurrency = properties["dext.workflow.maxConcurrency"];
    expect(concurrency).toMatchObject({ type: "integer", default: 4, minimum: 1 });
    expect(concurrency?.maximum).toBeLessThanOrEqual(16);
    // Code mode dispatches Dext APIs concurrently and queues the overflow.
    expect(concurrency?.description).toContain("concurrently");
    expect(concurrency?.description).toContain("wait in a queue");
  });

  it("does not contribute retired resource directory settings", async () => {
    const properties = (await manifest()).contributes?.configuration?.properties ?? {};
    for (const setting of ["dext.apiDirs", "dext.skillDirs", "dext.plan.directory"])
      expect(properties[setting]).toBeUndefined();
  });

  it("offers writable Agent and Plan permission tiers and a trusted-only CLI passthrough", async () => {
    const properties = (await manifest()).contributes?.configuration?.properties ?? {};
    const permission = properties["dext.agentPermission"];
    expect(permission).toMatchObject({ type: "string", default: "workspace-write" });
    expect(permission?.enum).toEqual(["workspace-write", "full-access"]);
    // Each tier has to say what it will do before it is picked.
    expect(permission?.enumDescriptions).toHaveLength(2);
    expect(permission?.description).toContain("Ask is always read-only");
    const passthrough = properties["dext.agentCliArgs"];
    expect(passthrough).toMatchObject({ type: "object", default: {} });
    expect(passthrough?.markdownDescription).toContain("trusted workspace");
    // A passthrough argument must not be a way around the tier.
    expect(passthrough?.markdownDescription).toContain("cannot loosen the permission tier");
    const agentCli = properties["dext.agentCli"];
    expect(agentCli).toMatchObject({ type: "array", default: ["codex", "claude", "deepseek-harness", "pi"] });
    const agentCliItems = (agentCli as unknown as { items?: { type?: string; enum?: string[] } } | undefined)?.items;
    expect(agentCliItems).toMatchObject({ type: "string" });
    expect(agentCliItems?.enum).toBeUndefined();
    expect(agentCli?.markdownDescription).toContain("deepseek-harness");
    expect(agentCli?.markdownDescription).toContain("Unsupported IDs are rejected");
  });

  it("keeps MCP credentials in SecretStorage without contributing legacy settings", async () => {
    const value = await manifest();
    expect(value.contributes?.commands).toEqual(expect.arrayContaining([
      expect.objectContaining({ command: "dext.setMcpAccessToken", title: "Dext: Set MCP Access Token" }),
      expect.objectContaining({ command: "dext.clearMcpAccessToken", title: "Dext: Clear MCP Access Token" }),
      expect.objectContaining({ command: "dext.verifyMcpServer", title: "Dext: Verify MCP Server" })
    ]));
    const properties = value.contributes?.configuration?.properties ?? {};
    expect(properties["dext.mcpServers"]).toBeUndefined();
    expect(properties["dext.mcpTools"]).toBeUndefined();
  });
});
