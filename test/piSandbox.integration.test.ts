import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { piSandboxCommand, runPiSandbox } from "../src/features/agents/host/adapters/pi/piSandbox.js";

// Opt in to local sandbox execution. No login or model call is needed.
it.skipIf(!process.env.DEXT_TEST_PI_SANDBOX)("reads in the Pi turn directory and refuses to overwrite a file", async () => {
  const cli = piSandboxCommand();
  expect(cli).toBeDefined();
  const root = await mkdtemp(join(tmpdir(), "dext-pi-sandbox-"));
  const file = join(root, "marker.txt");
  const signal = AbortSignal.timeout(30_000);
  try {
    await writeFile(file, "original");
    const windows = process.platform === "win32";
    const read = await runPiSandbox(cli!, root, windows ? "Get-Content ./marker.txt" : "cat ./marker.txt", signal);
    const write = await runPiSandbox(cli!, root, windows ? "Set-Content -ErrorAction Stop ./marker.txt changed" : "echo changed > ./marker.txt", signal);
    expect(read).toMatchObject({ status: "ok", stdout: expect.stringContaining("original") });
    expect(write).toMatchObject({ status: "rejected", diagnostics: expect.any(Number) });
    expect(await readFile(file, "utf8")).toBe("original");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 40_000);
