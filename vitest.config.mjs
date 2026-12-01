import { configDefaults, defineConfig } from "vitest/config";

const gitWorktreeSuites = [
  "test/conversationWorktree.test.ts",
  "test/turnSnapshots.test.ts",
  "test/worktreeConflict.test.ts",
  "test/worktreeDelivery.test.ts",
  "test/worktreeGit.test.ts",
  "test/worktreeUi.test.ts"
];

export default defineConfig({
  test: {
    environment: "node",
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
          // These suites start many real Git processes against temporary repositories.
          maxWorkers: 2,
          sequence: { groupOrder: 1 }
        }
      }
    ]
  }
});
