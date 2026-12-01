import { agent, type AgentResult } from "dext";
import { reviewState } from "./review.ts";
import { findingList, FIX_DECISIONS, FIX_PATHS, readDecisions, readFixPaths, relatedVerificationChecks, type ReviewFinding } from "./reviewFindings.ts";

const FINDING_ID = /^R-[0-9a-f]{12}$/u;

function composeFindingsTask(targets: readonly ReviewFinding[], findings: readonly ReviewFinding[]): string {
  return [
    "把下面列出的问题作为一批处理。先核对复现条件、共享根因和受影响的调用路径，再一起修改相关代码和测试。",
    "提交修复结果前，针对最终差异核对受影响的行为约定和已有测试，验证原问题及修复触及的边界分支。区分会影响结果的输入、状态和平台差异。发现本批改动破坏现有行为时，在同一次修复中纠正并重跑相关检查。",
    findingList(targets),
    relatedVerificationChecks(targets, findings),
    `${FIX_PATHS}\n逐行列出你实际编辑的文件，格式为 - \`path\`，包括回归测试。没有改动时写（无）。`,
    `${FIX_DECISIONS}\n每个 ID 恰好一行，格式为 - \`ID\` | \`fixed\` | 验证命令与通过结果，或 - \`ID\` | \`open\` | 未修复的原因。确认问题已不存在且验证通过也可报 fixed。未通过验证、无法验证或需要修改 spec 时保留 open。逐条记录后的说明和表格放在单独的「### 修复摘要」小节。`
  ].filter(Boolean).join("\n\n");
}

function stopFix(text: string): AgentResult {
  console.log(text);
  return { kind: "agent", text };
}

async function runFix(input: string): Promise<AgentResult> {
  return await agent({ input, patch: false, rules: ["git/fix.md"], echo: true });
}

/**
 * Fix review findings within the scope set by `git/fix.md` or the caller's
 * explicit request. Code only: it never edits `openspec/` or `tasks.md`,
 * and reports instead when a fix would change a spec Requirement. Writes
 * directly, so `git.review` verifies the results. With no input it uses the
 * outstanding blocking findings from the last workspace review.
 * @param input A finding ID, an array of IDs to fix in one run, a custom fix
 * request, or `""` to use the default outstanding findings. An explicit array
 * must be non-empty and every ID must be fixable in the current review.
 */
export async function fix(input: string | readonly string[] = ""): Promise<AgentResult> {
  const text = typeof input === "string" ? input : "";
  const request = text.trim();
  const singleId = FINDING_ID.test(request) ? [request] : [];
  const ids = new Set(typeof input === "string" ? singleId : input.map((id) => typeof id === "string" ? id.trim() : ""));
  if (typeof input !== "string" && (!ids.size || [...ids].some((id) => !FINDING_ID.test(id)))) {
    return stopFix("git.fix：请传入非空的有效问题 ID 数组，例如 [\"R-0123456789ab\"]。");
  }
  const explicit = ids.size > 0;
  const managed = !request || explicit;
  const previous = await reviewState.read();
  const before = await reviewState.snapshot(managed).catch(() => null);
  const current = previous && before && (before.head === previous.head || explicit) ? previous : null;
  let targets: ReviewFinding[] = [];
  if (managed) {
    if (!current?.findings || !before) {
      return stopFix('git.fix：当前没有可用的逐条审查结果。先运行 review("workspace")。');
    }
    const findings = current.head === before.head ? current.findings : current.findings.filter(({ status }) => status === "deferred");
    if (findings.some(({ status }) => status === "pending")) {
      return stopFix('git.fix：已有一批问题待复核，运行 review("workspace") 后再决定是否继续修。');
    }
    const open = findings.filter(({ status }) => status === "open" || (explicit && status === "deferred"));
    targets = open.filter((item) => explicit ? ids.has(item.id) : !item.explicitFix && !reviewState.wasTried(item, before));
    if (explicit && targets.length !== ids.size) {
      const found = new Set(targets.map(({ id }) => id));
      const missing = [...ids].filter((id) => !found.has(id));
      return stopFix(`git.fix：当前没有可修复的 ${missing.join("、")}。`);
    }
    if (!targets.length) {
      if (!open.length) return stopFix("git.fix：当前没有待修复的问题。");
      const details = open.map((item) => `- ${item.id} ${item.title}${item.evidence ? ` — ${item.evidence}` : ""}`).join("\n");
      return stopFix(`git.fix：默认修复已结束。以下问题需要明确选择后再修，可用 git.fix("问题 ID") 或 git.fix(["问题 ID", "另一个问题 ID"])。\n${details}`);
    }
  }

  const task = managed ? composeFindingsTask(targets, current?.findings ?? []) : text;
  let report = "";
  try {
    const result = await runFix(task);
    report = result.text;
    return result;
  } finally {
    const decisions = managed ? readDecisions(report, FIX_DECISIONS, targets, "fixed") : undefined;
    if (managed && !decisions) console.log("git.fix：缺少有效的逐条修复结果，记录本次尝试并保留原状态。");
    await reviewState.markFixed(current, before, targets, { decisions, claimedPaths: managed ? readFixPaths(report) : [] }).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      console.log(`git.fix：没能保存本次修复记录（${reason}）。请先核实当前审查状态。`);
    });
  }
}
