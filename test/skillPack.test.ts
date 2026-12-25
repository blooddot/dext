import { describe, expect, it } from "vitest";
import { formatSkillPackReport, normalizeSkillPackManifest, skillPackId } from "../src/features/resources/domain/skillPack.js";

const manifest = {
  name: "demo",
  source: "https://github.com/acme/demo",
  releaseTag: "v1.2.3",
  upstreamVersion: "1.2.3",
  commit: "abc123",
  license: "MIT",
  importedAt: "2026-10-26T00:00:00.000Z",
  skills: [{ id: "demo", name: "Demo", description: "Example skill", directory: "skills/demo", commands: ["demo-review"], warnings: [] }],
  commands: [{ id: "demo-review", title: "Review", description: "Review", skillId: "demo", source: ".opencode/command/review.md", file: "skill-packs/demo/commands/demo-review.md", status: "available" }],
  analysis: {
    mode: "ai",
    summary: "Selected the demo skill.",
    confidence: "high",
    selected: ["skills/demo"],
    excluded: [],
    skipped: [{ path: "examples/demo", reason: "example directory" }]
  }
};

describe("skill pack manifest", () => {
  it("normalizes a manifest and keeps the analysis decision", () => {
    const normalized = normalizeSkillPackManifest(manifest, "fallback");
    expect(normalized?.analysis).toMatchObject({
      mode: "ai",
      confidence: "high",
      selected: ["skills/demo"],
      skipped: [{ path: "examples/demo", reason: "example directory" }]
    });
    expect(normalized?.commands).toEqual([expect.objectContaining({ id: "demo-review", status: "available" })]);
  });

  it("defaults a missing analysis to deterministic", () => {
    const normalized = normalizeSkillPackManifest({ ...manifest, analysis: undefined }, "fallback");
    expect(normalized?.analysis.mode).toBe("deterministic");
    expect(normalized?.analysis.selected).toEqual(["skills/demo"]);
  });

  it("rejects a manifest without skills so the catalog can ignore it", () => {
    expect(normalizeSkillPackManifest({ name: "empty", skills: [] }, "fallback")).toBeUndefined();
    expect(normalizeSkillPackManifest(undefined, "fallback")).toBeUndefined();
  });

  it("derives safe pack ids", () => {
    expect(skillPackId("Demo Skills")).toBe("demo-skills");
    expect(skillPackId("../../etc")).toBe("etc");
    expect(skillPackId("")).toBe("skill-pack");
  });

  it("formats a report with the discovery mode and skipped candidates", () => {
    const report = formatSkillPackReport(normalizeSkillPackManifest(manifest, "fallback")!);
    expect(report).toContain("Discovery: AI-assisted selection");
    expect(report).toContain("Release: v1.2.3");
    expect(report).toContain("Upstream version: 1.2.3");
    expect(report).toContain("examples/demo: example directory");
    expect(report).toContain("Commands: demo-review (available)");
  });

  it("keeps hook records and lists them with their verbatim command", () => {
    const normalized = normalizeSkillPackManifest({
      ...manifest,
      hooks: [
        { agent: "claude", event: "SessionStart", matcher: "startup", command: "node activate.js", timeout: 15, source: "hooks/hooks.json", root: "" },
        { agent: "claude", event: "UserPromptSubmit", command: "node tracker.js", source: "hooks/hooks.json", root: "" },
        { agent: "claude", event: "Stop" }
      ]
    }, "fallback");
    expect(normalized?.hooks).toHaveLength(2);
    const report = formatSkillPackReport(normalized!);
    expect(report).toContain("## Hooks");
    expect(report).toContain("- claude SessionStart (matcher: startup, 15s): node activate.js");
    // A manifest without the field stays valid; an older Dext ignores it.
    expect(normalizeSkillPackManifest(manifest, "fallback")?.hooks).toBeUndefined();
  });
});
