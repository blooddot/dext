import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { insideRoot } from "../../src/platform/node/insideRoot.js";
import { runWorktreeGit } from "../../src/platform/node/worktreeGit.js";

const repositoryConfig = `[user]
  email = dext-tests@example.invalid
  name = Dext Test
[core]
  hooksPath = .git/no-hooks
  autocrlf = false
[commit]
  gpgSign = false
`;

export async function createWorktreeRepository() {
  const workspace = await realpath(process.cwd());
  const directory = await mkdtemp(join(workspace, ".tmp-worktree-"));
  const cleanup = async () => {
    const resolved = await realpath(directory);
    if (!insideRoot(workspace, resolved, { allowRoot: false }) || resolved !== directory) {
      throw new Error("Temporary repository moved outside its fixture location.");
    }
    await rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  };
  try {
    const root = join(directory, "main repo");
    const template = join(directory, "template");
    await Promise.all([mkdir(root), mkdir(template)]);
    await Promise.all([
      writeFile(join(template, "config"), repositoryConfig),
      writeFile(join(root, "tracked.txt"), "base\n"),
      writeFile(join(root, "rename me.txt"), "rename\n")
    ]);
    const git = (...args: string[]) => runWorktreeGit(root, args);
    await git("init", "--initial-branch=main", `--template=${template}`);
    await git("add", "--", "tracked.txt", "rename me.txt");
    await git("commit", "-m", "base");
    const head = (await git("rev-parse", "HEAD")).trim();
    return { directory, root, git, head, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
