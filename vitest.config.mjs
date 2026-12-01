import { basename } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
import { BaseSequencer } from "vitest/node";

const gitWorktreeSuites = [
  "test/conversationWorktree.test.ts",
  "test/turnSnapshots.test.ts",
  "test/worktreeConflict.test.ts",
  "test/worktreeDelivery.test.ts",
  "test/worktreeGit.test.ts",
  "test/worktreeUi.test.ts"
];

class PackageSequencer extends BaseSequencer {
  async sort(files) {
    const sorted = await super.sort(files);
    const index = sorted.findIndex((file) => basename(file.moduleId) === "worktreeDelivery.test.ts");
    // The tag filter leaves one Git test in this file. Start it alongside the other suites.
    if (index > 0) sorted.unshift(...sorted.splice(index, 1));
    return sorted;
  }
}

export default defineConfig(({ mode }) => ({
  test: {
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,mjs}"],
      reporter: ["text-summary", "html"]
    },
    tags: [
      { name: "worktree-integration", description: "Worktree scenarios that exercise real Git repositories" },
      { name: "worktree-smoke", description: "Worktree integration scenario run during packaging" }
    ],
    // Hooks that load a heavy module graph can spend longer than the 10s default
    // transforming it while the whole suite runs in parallel, which surfaces as a
    // spurious "Hook timed out" failure rather than a real problem.
    hookTimeout: 60000,
    // Tests that spawn real processes (node --version, CLIs) need more than 5s when the
    // whole suite runs in parallel; the default surfaces as a spurious timeout.
    testTimeout: 20000,
    ...(mode === "package" ? { sequence: { sequencer: PackageSequencer } } : {}),
    projects: [
      {
        extends: true,
        test: {
          name: "default",
          include: ["test/**/*.test.ts"],
          exclude: [...configDefaults.exclude, ...gitWorktreeSuites],
          sequence: { groupOrder: 0 }
        }
      },
      {
        extends: true,
        test: {
          name: "git-worktree",
          include: gitWorktreeSuites,
          // Packaging selects only the worktree smoke test. Full test runs keep Git separate.
          ...(mode === "package"
            ? { sequence: { groupOrder: 0 } }
            : { maxWorkers: 2, sequence: { groupOrder: 1 } })
        }
      }
    ]
  }
}));
