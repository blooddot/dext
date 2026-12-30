# Project resources

[Managing resources](#managing-resources) · [Skills and rules](#skills-and-rules) · [MCP tools](#mcp-tools)

## Managing resources

Run **Dext: View Resources**. **Project** contains team resources. **Global** contains local resources. **Dext** includes built-in APIs and Node and JavaScript references. Import Node modules by name and use JavaScript globals directly.

1. Choose **New API / New MCP / New Skill / New Rule**. Check the resource type and Project or Global scope. Use **Edit in Dext** for existing entries.
2. Creating an API, rule or Skill runs `api.create` in Code. In the form, choose a destination, describe the goal and sample inputs, and click **Create**. Dext validates the draft, creates the files, and opens the main file. Click filenames to inspect related files. For APIs, check **Execution flow**. Before further edits, **Undo creation** moves the newly created files to the trash. Dext blocks undo if there are unsaved or external changes.
3. Continue editing in the same conversation or choose **Edit in Dext** to open the `api.edit()` form for a resource. Review changes in the VS Code diff editor and choose **Apply** to save or discard the draft. If a filename or save conflict occurs, the draft remains available for revision.
4. Listing, checking, finding references, formatting and deleting show reusable Code calls. See [Manage resources](workflows.md#manage-resources).
5. Confirm the connection and tools for MCP, or the installation for a GitHub Skill. After saving, try the resource where you intend to use it. Removing one Skill from an imported pack uninstalls the whole pack.

| Project path | Purpose |
| --- | --- |
| `.dext/api/` | Importable TypeScript workflow modules |
| `.dext/templates/` | Common template location. Pass the file path as `source` to `template` |
| `.dext/skills/<id>/SKILL.md` | Reusable task instructions and supporting files |
| `.dext/skill-packs/` | Conversation menu manifests, imported pack sources, versions, and commands |
| `.dext/rules/` and `.dext/rule-packs/` | Rule text and conversation menu manifests |
| `.dext/mcp/` | MCP server and tool manifests |

**Template example**  Save this as `.dext/templates/summary.md`. Set known fields with `values`. The model fills the remaining fields. The caller can save the rendered text returned by `template`.

```md
---
dext-template:
  format: markdown
  title: Report title
  summary: Summarize this change in one sentence
---
# {{title}}

{{summary}}
```

```ts
import { template } from "dext";

const report = await template({
  source: ".dext/templates/summary.md",
  input: "The search box now lets users clear the query.",
  values: { title: "Release notes" }
});
console.log(report.text);
```

## Skills and rules

The **Skills** and **Rules** menus in Input show installed resources listed in project and global pack manifests. A button is hidden when its menu has no entries. Standalone Skills remain available in Code and APIs.

For example, if `.dext/skills/review/SKILL.md` exists, create `.dext/skill-packs/team/pack.json` and reload resources to list it under **Skills**.

```json
{
  "name": "Team",
  "skills": [{ "id": "review" }]
}
```

**Skills describe how to perform tasks.** Select a Skill under **Skills** to make it available to the backend in the current conversation. Type `/` at the start of a chat message to find commands provided by selected Skills. To invoke one explicitly in Code, use `await skill({ skill: "review", input: "Review current changes" })` with an installed ID. Skills default to read-only. Pass `apply: true` only to allow writes.

**Installation and updates**  In the creation form, select **Skill** to enter a description or **Skill from GitHub** to paste a public GitHub repository, directory, or SKILL.md link. A repository URL defaults to the latest stable release when available. Use a tag or commit link to pin a version. Review the source and candidates, click **Install**, then select the Skill under Skills. Use **Update Skill pack** for updates. After switching backends, check for a matching or shared variant.

**Rules describe conventions to follow.** Save the text in `.dext/rules/review.md`. To make the rule selectable under **Rules**, create `.dext/rule-packs/team/pack.json` and reload resources.

```json
{
  "name": "Team",
  "rules": ["rules/review.md"]
}
```

New conversations start with no rules selected. Ask, Agent, and Plan load rules in selection order. Deselecting a rule takes effect next turn. Start a new conversation to exclude old instructions from history. In Code, pass `rules: ["review.md"]` and `skills: ["review"]` to individual calls to `ask`, `agent`, `plan`, or `template`, using available resources.

## MCP tools

1. In **New MCP**, specify a server and scope. For stdio, supply a command and arguments. For HTTP, supply the endpoint. Review the command or address before connecting. Store tokens with **Dext: Set MCP Access Token** to keep credentials out of project manifests.
2. Confirm the configuration and click **Discover tools** to run the command or connect. Select only the tools you want to expose. Click **Save MCP** to save and open the `.jsonc` manifest. Replace the example command `my-docs-mcp` with your installed server.

```jsonc
{
  "name": "docs",
  "transport": "stdio",
  "command": "my-docs-mcp",
  "args": ["--stdio"],
  "tools": [{
    "name": "read",
    "description": "Read a document",
    "inputSchema": {
      "type": "object",
      "properties": { "uri": { "type": "string" } },
      "required": ["uri"]
    }
  }]
}
```

3. Check the connection and manifest diagnostics in Resources. Test with known read-only input. In Code, use `import { mcp } from "dext"` and call `await mcp.docs.read({ uri: "README.md" })`. For hyphenated names, use `mcp["team-docs"]["read-file"](...)`.
4. Check required and unknown arguments against the manifest. Read the declared output fields when a schema is present. Otherwise inspect `content`, `structured`, or `images` in the `mcpRaw` result. Project manifests can contribute types. Global manifests are local to this machine. Check chat CLI tool configuration separately from Code.

## Manage resources in Code

Use `api.flow({ path })` on the details page for static calls. Check and upgrade packs with `skills.check` and `skills.upgrade`. Import GitHub packs with `api.create("skill")`. Review the script, command and working directory before `skills.install` or `skills.update`. Use `api.verify({ mcp: "docs" })` to verify a connection. Credentials stay in the extension.
