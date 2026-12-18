import { agent, type AgentResult } from "dext";

/** 按功能拆分当前工作区的改动，可传入本次提交的额外要求。 */
export async function commit(input = ""): Promise<AgentResult> {
  if (arguments.length > 1 || typeof input !== "string") {
    throw new TypeError("commit() 只接受一个可选的字符串参数。");
  }
  return agent({
    input: input || "请整理当前工作区的改动，按功能创建独立的 Conventional Commit。",
    apply: true,
    patch: false,
    rules: ["git/commit.md"],
    echo: true
  });
}
