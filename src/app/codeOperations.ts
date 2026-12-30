import { history } from "./operations/history/index.js";
import { skills } from "./operations/skills/index.js";
import { review } from "./operations/review/index.js";
import { problems } from "./operations/problems/index.js";
import type { ApiEditResult } from "../shared/contracts/resourceResults.js";
import type { AskResult } from "../shared/contracts/types.js";
import type { DextApplication } from "./application.js";
import type { ResolvedInvocation } from "../shared/contracts/types.js";
import type { ResourceSession } from "../features/resources/contracts/resourceSession.js";
import type { ResourceOperations } from "../features/resources/host/resourceOperations.js";
import { api } from "./operations/api/index.js";

export interface OperationCall { app: DextApplication; call: ResolvedInvocation }
export interface ResourceCall extends OperationCall { resources: ResourceOperations }
export interface DraftCall extends OperationCall { current: ResourceSession | undefined; input: string; trusted: boolean }

const { create, edit, refactor, verify, ...catalog } = api;
const drafts = { create, edit, refactor };

export function draftOperation(context: DraftCall): Promise<{ resource?: ResourceSession; result: AskResult | ApiEditResult }> {
  const key = context.call.method.id.slice(4);
  if (!Object.hasOwn(drafts, key)) throw new Error("Unknown draft operation.");
  return drafts[key as keyof typeof drafts](context);
}

export async function runOperation(app: DextApplication, call: ResolvedInvocation) {
  call.metadata.signal?.throwIfAborted();
  const [group, key] = call.method.id.split(".");
  if (!key) throw new Error("Invalid operation.");
  if (group === "api" && key === "verify") return verify({ app, call });
  if (group === "api" && Object.hasOwn(catalog, key)) {
    if (!app.resourceOperations) throw new Error("The resource catalog is unavailable.");
    return catalog[key as keyof typeof catalog]({ app, call, resources: app.resourceOperations });
  }
  if (group === "problems" && Object.hasOwn(problems, key)) return problems[key as keyof typeof problems]({ app, call });
  if (group === "review" && Object.hasOwn(review, key)) return review[key as keyof typeof review]({ app, call });
  if (group === "skills" && Object.hasOwn(skills, key)) return skills[key as keyof typeof skills]({ app, call });
  if (group === "history" && Object.hasOwn(history, key)) return history[key as keyof typeof history]({ app, call });
  throw new Error("Unknown operation.");
}
