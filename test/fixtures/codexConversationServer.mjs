import { join } from "node:path";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
if (process.argv[3] === "generate-json-schema") {
  const directory = join(process.argv.at(-1), "v2");
  await mkdir(directory);
  await writeFile(join(directory, "ThreadForkParams.json"), JSON.stringify({ properties: { lastTurnId: {} } }));
  process.exit(0);
}
const scenario = process.env.DEXT_QUESTION_TEST ?? "blocking";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ method, params: { threadId: "thread-1", turnId: "turn-1", ...params } });
const diagnosticError = {
  message: "Selected model is at capacity. Please try a different model.",
  codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } },
  additionalDetails: "request_id=req-fixture; retry after 30s"
};
const finish = (answer) => {
  notify("item/completed", { item: { type: "agentMessage", id: "final", text: `Received: ${answer}`, phase: "final_answer" } });
  notify("turn/completed", { turn: { id: "turn-1", status: "completed" } });
};
let config;
let extraRoots;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result, error } = JSON.parse(line);
  if (id === "approval" && !method) {
    finish(JSON.stringify({ result, sandbox: config.sandbox, policy: config.approvalPolicy, reviewer: config.approvalsReviewer })); continue;
  }
  if (id === "question-1" && !method) {
    if (error) process.exit(3);
    notify("serverRequest/resolved", { requestId: id });
    finish(result.answers.q1?.answers[0] ?? "skipped"); continue;
  }
  if (!method || id === undefined) continue;
  if (method === "initialize") send({ id, result: {
    userAgent: `${params.clientInfo.name}/${scenario === "old-native-config" ? "0.168.0" : "0.177.4"} (fixture)`
  } });
  else if (method === "skills/extraRoots/set") {
    extraRoots = params.extraRoots;
    send({ id, result: {} });
  } else if (method === "skills/list") {
    const skills = await Promise.all(extraRoots.map(async (path, index) => ({
      path: scenario === "linked-skill" ? await realpath(join(path, "SKILL.md"))
        : join(process.platform === "win32" ? path.replace(/^[a-z]:/i, drive => drive.toUpperCase()) : path, "SKILL.md"),
      name: `native-${index}`, enabled: scenario !== "disabled-skill"
    })));
    send({ id, result: { data: [{ skills }] } });
  }
  else if (method === "config/read") {
    if (scenario === "missing-native-config") send({ id, result: { config: {} } });
    else if (scenario === "unreadable-native-config") send({ id, error: { code: -32601, message: "Config unavailable" } });
    else send({ id, result: { config: { developer_instructions: scenario === "user-native-config" ? "Configured developer prompt" : null } } });
  }
  else if (["thread/start", "thread/resume", "thread/fork"].includes(method)) {
    if (scenario === "reject-native-config" && params.developerInstructions) {
      send({ id, error: { code: -32602, message: "unknown field developerInstructions" } }); continue;
    }
    if (scenario === "rpc-error") {
      send({ id, error: { code: -32000, message: diagnosticError.message, data: diagnosticError } }); continue;
    }
    config = { method, ...params }; send({ id, result: { thread: { id: "thread-1" },
      ...(scenario === "auto-review" ? { approvalsReviewer: "auto_review" } : {}) } });
  } else if (method === "turn/start") {
    if (scenario === "reject-context") {
      send({ id, error: { code: -32000, message: "Turn rejected" } }); continue;
    }
    notify("turn/started", { turn: { id: "turn-1", status: "inProgress" } });
    send({ id, result: { turn: { id: "turn-1" } } });
    if (scenario === "steer") continue;
    if (scenario === "plan-progress") {
      notify("item/completed", { item: { type: "agentMessage", id: "step", phase: "commentary",
        text: '<!-- dext-todo: {"updates":[{"id":"plan-1","status":"completed"}]} -->' } });
      finish("private final answer");
      continue;
    }
    if (scenario === "skills" || scenario === "linked-skill") { finish(JSON.stringify({ extraRoots, ephemeral: config.ephemeral, input: params.input, outputSchema: params.outputSchema })); continue; }
    if (scenario.startsWith("approval-")) {
      const kind = scenario.slice(9);
      if (kind === "fileChange") notify("item/started", { item: { type: "fileChange", id: "call-1",
        changes: [{ path: "../shared/config.ts", diff: "+export const enabled = true;" }] } });
      send({ id: "approval", method: "item/" + (["fileChange", "permissions"].includes(kind) ? kind : "commandExecution") + "/requestApproval",
        params: { threadId: "thread-1", turnId: kind === "stale" ? "old" : "turn-1", itemId: "call-1",
          cwd: process.cwd(), command: "git status", reason: "Read repository", availableDecisions: kind === "session" ? ["acceptForSession", "decline"] : ["accept", "decline"] } });
      if (kind === "withdraw") {
        notify("serverRequest/resolved", { requestId: "approval" });
        finish("withdrawn");
      }
      continue;
    }
    if (scenario === "error-notification") { notify("error", { error: diagnosticError, willRetry: false }); continue; }
    if (scenario === "failed-turn") { notify("turn/completed", { turn: { id: "turn-1", status: "failed", error: diagnosticError } }); continue; }
    if (scenario === "retry-error") { notify("error", { error: diagnosticError, willRetry: true }); finish("retry succeeded"); continue; }
    if (scenario === "slow") { setTimeout(() => finish("slow"), 120); continue; }
    if (scenario === "late-turn") {
      // Completed plus a frame after it, in one chunk: the runner must notice the
      // second one arrived with no turn to receive it.
      const lines = [
        { method: "item/completed", params: { threadId: "thread-1", turnId: "turn-1", item: { type: "agentMessage", id: "final", text: "Received: late", phase: "final_answer" } } },
        { method: "turn/completed", params: { threadId: "thread-1", turnId: "turn-1", turn: { id: "turn-1", status: "completed" } } },
        { method: "turn/started", params: { threadId: "thread-1", turnId: "turn-2", turn: { id: "turn-2", status: "inProgress" } } }
      ];
      process.stdout.write(`${lines.map((value) => JSON.stringify(value)).join("\n")}\n`);
      continue;
    }
    if (scenario === "config" || scenario.endsWith("native-config")) { finish(JSON.stringify({ config, input: params.input, additionalContext: params.additionalContext })); continue; }
    if (scenario === "exit") { process.exit(2); }
    if (scenario === "async" || scenario === "expires" || scenario === "steer-fails") {
      notify("item/started", { item: { type: "agentMessage", id: "async-1", delivery: "async", text: "" } });
      notify("item/agentMessage/delta", { itemId: "async-1", delta: "Question in plain text" });
      const item = { type: "agentMessage", id: "async-1", delivery: "async", questions: [{ title: "Does it highlight?", options: ["Yes", "No"] }] };
      notify("item/completed", { item });
      notify("item/completed", { item }); // replay must not ask twice
      if (scenario === "expires") setTimeout(() => finish("expired"), 80);
    } else {
      send({ id: "question-1", method: "item/tool/requestUserInput", params: {
        threadId: "thread-1", turnId: "turn-1", itemId: "tool-1", isBlocking: true,
        questions: [{ id: "q1", header: "Highlight", question: "Does it highlight?", isSecret: scenario === "secret", isOther: true,
          options: [{ label: "Yes", description: "A border appears" }, { label: "No", description: "No change" }] }]
      } });
      if (scenario === "resolved") setTimeout(() => {
        notify("serverRequest/resolved", { requestId: "question-1" }); finish("resolved");
      }, 80);
    }
  } else if (method === "turn/steer") {
    if (params.expectedTurnId !== "turn-1") process.exit(4);
    if (scenario === "steer-fails") { send({ id, error: { message: "Turn no longer accepts answers" } }); continue; }
    send({ id, result: { turnId: "turn-1" } });
    if (scenario === "steer") finish(JSON.stringify(params));
    else setTimeout(() => finish(params.input[0].text), 20);
  } else if (method === "turn/interrupt") { send({ id, result: {} }); process.exit(0); }
  else send({ id, error: { message: "Unknown fixture request" } });
}
