import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,mjs}"],
      reporter: ["text-summary", "html"]
    },
    include: ["test/**/*.test.ts"],
    // Hooks that load a heavy module graph can spend longer than the 10s default
    // transforming it while the whole suite runs in parallel, which surfaces as a
    // spurious "Hook timed out" failure rather than a real problem.
    hookTimeout: 60000,
    // Allow for process startup and cleanup when the whole suite runs in parallel.
    testTimeout: 60_000
  }
});
