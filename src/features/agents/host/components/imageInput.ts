import { open } from "node:fs/promises";
import { extname } from "node:path";
import { uniqueLocalPaths } from "../../../../platform/node/localPath.js";
import type { AgentConversationRequest } from "../../contracts/agentRunner.js";
import type { AgentInputAnswers, AgentInputQuestion, ExecutionMetadata } from "../../../../shared/contracts/types.js";

/** Native replies carry strings. Preserve the compact answer for history and
 * never reinterpret passwords or provider-defined option labels as files. */
export function providerAnswers(metadata: Readonly<ExecutionMetadata>, questions: readonly AgentInputQuestion[], answers: AgentInputAnswers): AgentInputAnswers {
  const expand = metadata.resolveAnswerReferences;
  if (!expand) return answers;
  const result = { ...answers };
  for (const question of questions) {
    const answer = answers[question.id];
    if (!answer || question.isSecret) continue;
    result[question.id] = { answers: answer.answers.map(text =>
      question.options.some(option => option.label === text) ? text : expand(text)) };
  }
  return result;
}

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"
};

interface ImageInput {
  type: "image";
  data: string;
  mimeType: string;
}

function imageHeader(bytes: Buffer, mime: string): boolean {
  if (mime === "image/png") return bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
  if (mime === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mime === "image/gif") return /^GIF8[79]a/.test(bytes.toString("ascii", 0, 6));
  return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
}

async function readImage(path: string, mimeType: string, local: boolean) {
  const handle = await open(path, "r");
  try {
    if (!(await handle.stat()).isFile()) return;
    // WebP has the longest signature. A positional read leaves the cursor at
    // zero for backends that need the full image instead of a local path.
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (!imageHeader(header.subarray(0, bytesRead), mimeType)) return;
    if (local) return { type: "localImage" as const, path };
    return { type: "image" as const, mimeType, data: await handle.readFile("base64") };
  } finally {
    await handle.close();
  }
}

/** Only explicit Dext attachments are eligible. The backend sets input limits. */
export async function imageInput(request: AgentConversationRequest, enabled: boolean, local = false, input = request.input, imagePaths = request.metadata.imagePaths) {
  const images: ImageInput[] = [];
  const paths: { type: "localImage"; path: string }[] = [];
  const fallback: string[] = [];
  // A steer can arrive during tool execution. Only the initial prompt is
  // part of startup, never reset the phase for a follow-up message.
  const initialImages = imagePaths === request.metadata.imagePaths && imagePaths?.length;
  if (initialImages) request.metadata.onTurnPhase?.("attachments");
  for (const path of uniqueLocalPaths(imagePaths ?? [])) {
    const mimeType = IMAGE_TYPES[extname(path).toLowerCase()];
    // An attachment can expire between composition and dispatch.
    const image = enabled && request.workspaceTrusted && mimeType
      ? await readImage(path, mimeType, local).catch(() => undefined)
      : undefined;
    if (image?.type === "localImage") paths.push(image);
    else if (image) images.push(image);
    else fallback.push(path);
  }
  if (initialImages) request.metadata.onTurnPhase?.("startup");
  const text = fallback.length ? input + "\n\nDext attachment files (read-only):\n- " + fallback.join("\n- ") : input;
  return { text, images, paths };
}
