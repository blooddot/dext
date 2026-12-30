# 项目资源

[资源管理](#资源管理) · [Skills 与规则](#skills-与规则) · [MCP 工具](#mcp-工具)

## 资源管理

执行 **Dext: View Resources**。**Project** 放团队共享资源，**Global** 放本机资源，**Dext** 提供内置 API 和 Node、JavaScript 参考。Node 参考中的模块直接按模块名 import，JavaScript 全局对象直接使用。

1. 从资源入口选择 **New API / New MCP / New Skill / New Rule**，确认资源种类和 Project 或 Global 范围。修改已有条目可用 **Edit in Dext**。
2. 新建 API、Rule 或 Skill 会直接运行 `api.create`。在 Code 会话的表单里选择保存位置、填写目标与示例输入，再点 **Create**。校验通过后 Dext 会创建文件并打开主文件。点文件名可打开关联文件。API 还可以查看 **Execution flow**。在继续修改前，可用 **Undo creation** 将本次创建的文件移至回收站。文件有未保存或外部改动时，Dext 会阻止撤销。
3. 在原对话继续修改，或对已有资源使用 **Edit in Dext** 打开 `api.edit()` 表单。在 VS Code 差异视图里核对改动，选择 **Apply** 写入，或丢弃草稿。遇到同名文件或保存冲突时，草稿会保留，可重新描述需求。
4. 列表、结构检查、查找引用、格式化和删除都会在 Code 中显示可复制的调用。参见[管理资源](workflows.md#管理资源)。
5. MCP 需要确认连接和工具，GitHub Skill 需要确认安装。保存后从实际使用入口验证。删除导入包中的单个 Skill 会卸载整个包。

| 项目路径 | 用途 |
| --- | --- |
| `.dext/api/` | 可导入的 TypeScript 工作流模块 |
| `.dext/templates/` | 模板文件的常用位置，用 `template` 的 source 指向具体路径 |
| `.dext/skills/<id>/SKILL.md` | 可复用的任务说明与配套文件 |
| `.dext/skill-packs/` | 会话菜单清单、导入包的来源、版本与命令 |
| `.dext/rules/` 和 `.dext/rule-packs/` | 规则正文与会话菜单清单 |
| `.dext/mcp/` | MCP 服务器和可用工具清单 |

**模板示例**　将下面的内容保存到 `.dext/templates/summary.md`。用 `values` 固定已知字段，模型只填写其余字段。`template` 会返回渲染文本，保存到文件的操作由调用者决定。

```md
---
dext-template:
  format: markdown
  title: 报告标题
  summary: 一句话概括本次改动
---
# {{title}}

{{summary}}
```

```ts
import { template } from "dext";

const report = await template({
  source: ".dext/templates/summary.md",
  input: "搜索框现在支持清空关键字。",
  values: { title: "更新说明" }
});
console.log(report.text);
```

## Skills 与规则

输入区的 **Skills** 和 **Rules** 分别显示项目和全局包清单中列出的已安装资源。某一类没有可显示的条目时，对应按钮会隐藏。独立 Skill 仍可通过 Code 和 API 调用。

例如，已有 `.dext/skills/review/SKILL.md` 时，可创建 `.dext/skill-packs/team/pack.json` 并重新加载资源，让它出现在 **Skills** 菜单中。

```json
{
  "name": "Team",
  "skills": [{ "id": "review" }]
}
```

**Skill 说明如何完成一类任务。** 在输入区 **Skills** 勾选后，当前会话的后端可按任务使用。已选 Skill 提供的命令可在聊天输入开头键入 `/` 查找。需要在代码里指定运行某项时，用 `await skill({ skill: "review", input: "检查当前改动" })`，其中 `review` 换成已安装的 ID。默认只读，允许写入时才传 `apply: true`。

**安装与更新**　在创建表单中选择 **Skill** 并填写描述，或选择 **Skill from GitHub** 并粘贴公开 GitHub 仓库、目录或 SKILL.md 链接。裸仓库链接优先使用最新正式发布，指定版本可用带 tag 或 commit 的链接。核对来源与候选项，确认后点 **Install**，再到 Skills 勾选。更新用 **Update Skill pack**。切换后端后检查是否有对应版本或共享版本。

**规则说明需要遵守的约定。** 将正文放在 `.dext/rules/review.md`。要让它在 **Rules** 菜单可选，再创建 `.dext/rule-packs/team/pack.json` 并重新加载资源。

```json
{
  "name": "Team",
  "rules": ["rules/review.md"]
}
```

新会话默认没有选中规则。Ask、Agent、Plan 按所选顺序加载，取消勾选从下一轮起生效。若需排除历史中的旧指令，可新建会话。Code 中可对 `ask`、`agent`、`plan`、`template` 单独传 `rules: ["review.md"]` 和 `skills: ["review"]`，使用实际存在的资源。

## MCP 工具

1. 在 **New MCP** 中指定服务器和范围。stdio 需要可启动的命令和参数，HTTP 需要服务地址。检查即将启动的命令或连接的地址。需要令牌时用 **Dext: Set MCP Access Token**，避免将凭据写入项目清单。
2. 确认配置后点 **Discover tools** 启动命令或连接服务。只勾选要开放的工具，点击 **Save MCP** 保存并打开 `.jsonc` 清单。以下示例假设本机已有 `my-docs-mcp` 命令，请按实际服务替换。

```jsonc
{
  "name": "docs",
  "transport": "stdio",
  "command": "my-docs-mcp",
  "args": ["--stdio"],
  "tools": [{
    "name": "read",
    "description": "读取文档",
    "inputSchema": {
      "type": "object",
      "properties": { "uri": { "type": "string" } },
      "required": ["uri"]
    }
  }]
}
```

3. 保存后在 Resources 检查连接和清单诊断。先用已知的只读输入验证，例如在 Code 中 `import { mcp } from "dext"`，再调用 `await mcp.docs.read({ uri: "README.md" })`。带连字符的名称用 `mcp["team-docs"]["read-file"](...)`。
4. 调用前按清单检查必填字段和未知参数。声明输出结构时读取对应字段，否则检查 `mcpRaw` 结果里的 `content`、`structured` 或 `images`。项目清单可以参与生成类型，全局清单仅在本机生效。Code 能调用某个工具并不保证所选聊天 CLI 也已配置该工具。

## 通过 Code 管理资源

在 API 详情页用 `api.flow({ path })` 读取静态流程。资源页的检查和升级分别调用 `skills.check`、`skills.upgrade`。首次导入 GitHub 包使用 `api.create("skill")`。运行 `skills.install` 或 `skills.update` 前核对脚本路径、命令和工作目录。`api.verify({ mcp: "docs" })` 执行连接验证，凭据仍由扩展管理。
