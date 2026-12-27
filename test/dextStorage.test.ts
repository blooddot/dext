import { referencedAttachmentNames } from "../src/features/workspace/domain/fileReference.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DextStorage } from "../src/platform/vscode/dextStorage.js";

const storageState = vi.hoisted(() => ({ attachments: new Map<string, number>(), deleted: [] as string[] }));

vi.mock("vscode", () => ({
  FileType: { File: 1, Directory: 2 },
  FileSystemError: class extends Error { code = ""; },
  Uri: {
    parse: (value: string) => ({ scheme: value.split(":")[0], fsPath: new URL(value).pathname }),
    joinPath: (base: { fsPath: string }, ...parts: string[]) => {
      const fsPath = [base.fsPath, ...parts].join("/");
      return { fsPath, path: fsPath, toString: () => `file://${fsPath}` };
    }
  },
  workspace: {
    getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
    fs: {
      readDirectory: async () => [...storageState.attachments.keys()].map((fsPath) => [fsPath.split("/").at(-1), 1]),
      stat: async (uri: { fsPath: string }) => ({ type: 1, mtime: storageState.attachments.get(uri.fsPath) ?? 0, ctime: 0, size: 0 }),
      delete: async (uri: { fsPath: string }) => {
        storageState.attachments.delete(uri.fsPath);
        storageState.deleted.push(uri.fsPath);
      }
    }
  }
}));

const storage = new DextStorage({ fsPath: "/store" } as never);

beforeEach(() => {
  storageState.attachments.clear();
  storageState.deleted.length = 0;
});
const transcript = `conversation-${"a".repeat(24)}.md`;

describe("Dext storage attachments", () => {
  it("ignores embedded attachment and file tokens in URLs while resolving standalone tokens", () => {
    const log = "terminal-0123456789abcdef01234567.log";
    const image = "b".repeat(24) + ".png";
    const links = "https://example.org/@.dext-global/attachments/" + log
      + " HTTP://example.org/?q=@.dext/attachments/" + image + " https://example.org/@file:///hidden.ts";
    const images: string[] = [];
    expect(storage.attachmentPrompt(links, images)).toBe(links);
    expect(images).toEqual([]);
    expect([...referencedAttachmentNames(links)]).toEqual([]);
    const mixed = links + " @.dext-global/attachments/" + transcript + " @file:///visible.ts";
    expect(storage.attachmentPrompt(mixed)).toBe(mixed + "\n\nDext attachment files (read-only):\n- /store/attachments/" + transcript + "\n- /visible.ts");
  });

  it.each(["dext-review before src/a.ts#L1,1-L1,5", "dext-output"])("ignores paths in a %s snapshot but resolves references in the comment", header => {
    const code = "@.dext-global/attachments/" + "a".repeat(24) + ".png @file:///outside.ts";
    const review = "```" + header + "\n" + code + "\n```\nExplain this";
    const images: string[] = [];
    expect(storage.attachmentPrompt(review, images)).toBe(review);
    expect(images).toEqual([]);
    const message = review + " @.dext-global/attachments/" + transcript;
    expect(storage.attachmentPrompt(message)).toBe(message + "\n\nDext attachment files (read-only):\n- /store/attachments/" + transcript);
    expect([...referencedAttachmentNames(message)]).toEqual([transcript]);
  });

  it.each(["context", "review"])("resolves a %s snapshot to its local attachment path", prefix => {
    const name = prefix + "-" + "b".repeat(24) + ".md";
    expect(storage.attachmentPrompt("Read @.dext-global/attachments/" + name)).toContain("- /store/attachments/" + name);
  });

  it("hands an agent the path of a History transcript saved as an attachment", () => {
    expect(storage.attachmentPrompt(`Explain @.dext-global/attachments/${transcript}`))
      .toContain(`- /store/attachments/${transcript}`);
  });

  it("leaves a file name Dext never writes as ordinary text", () => {
    expect(storage.attachmentPrompt("@.dext-global/attachments/notes.md")).not.toContain("Dext attachment files");
  });

  it("separates explicit image attachments from video paths and external references", () => {
    const images: string[] = [];
    const clip = "a".repeat(24) + ".mp4";
    const still = "d".repeat(24) + ".png";
    const input = "@.dext-global/attachments/" + still + " @.dext-global/attachments/" + clip + " @file:///outside.png";
    const prompt = storage.attachmentPrompt(input, images);
    expect(images).toEqual(["/store/attachments/" + still]);
    expect(prompt).toContain("dext_video_frames");
    expect(prompt).not.toContain("- /store/attachments/" + still);
  });

  it("hands an agent the path of a pasted video attachment", () => {
    const clip = `${"b".repeat(24)}.mp4`;
    expect(storage.attachmentPrompt(`What goes wrong in @.dext-global/attachments/${clip}?`))
      .toContain(`- /store/attachments/${clip}`);
  });

  it("tells an agent which tool decodes a video, and only for a video", () => {
    const clip = `${"c".repeat(24)}.mp4`;
    const still = `${"d".repeat(24)}.png`;
    expect(storage.attachmentPrompt(`@.dext-global/attachments/${clip}`)).toContain("dext_video_frames");
    expect(storage.attachmentPrompt(`@.dext-global/attachments/${still}`)).not.toContain("dext_video_frames");
  });
});

describe("Dext attachment pruning", () => {
  it("keeps an old attachment that saved history still references", async () => {
    const oldest = `${"1".repeat(24)}.png`;
    const middle = `${"2".repeat(24)}.png`;
    const newest = `${"3".repeat(24)}.png`;
    storageState.attachments.set(`/store/attachments/${oldest}`, 1);
    storageState.attachments.set(`/store/attachments/${middle}`, 2);
    storageState.attachments.set(`/store/attachments/${newest}`, 3);

    await storage.pruneAttachments(2, undefined, () => referencedAttachmentNames(`![shot](@.dext-global/attachments/${oldest})`));

    expect(storageState.deleted).toEqual([`/store/attachments/${middle}`]);
    expect([...storageState.attachments.keys()]).toEqual([`/store/attachments/${oldest}`, `/store/attachments/${newest}`]);
  });

  it("deletes the oldest attachment when nothing references it", async () => {
    const oldest = `terminal-${"4".repeat(24)}.log`;
    const newest = `terminal-${"5".repeat(24)}.log`;
    storageState.attachments.set(`/store/attachments/${oldest}`, 1);
    storageState.attachments.set(`/store/attachments/${newest}`, 2);

    await storage.pruneAttachments(1);

    expect(storageState.deleted).toEqual([`/store/attachments/${oldest}`]);
  });
});
