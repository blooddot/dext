import { normalize } from "node:path";

/** Quote Windows batch arguments for cmd.exe, including its second parsing
 * pass through npm-style launchers. Never inspect or rewrite a launcher. */
export function cliInvocation(command: string, args: readonly string[]): { command: string; args: string[]; windowsVerbatimArguments: boolean } {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) return { command, args: [...args], windowsVerbatimArguments: false };
  const meta = /([()\][%!^"`<>&|;, *?])/g;
  const double = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(command);
  const quote = (arg: string): string => {
    let value = `"${arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, '$1$1')}"`.replace(meta, "^$1");
    if (double) value = value.replace(meta, "^$1");
    return value;
  };
  return { command: process.env.ComSpec || process.env.comspec || "cmd.exe", args: ["/d", "/s", "/c", `"${normalize(command).replace(meta, "^$1")} ${args.map(quote).join(" ")}"`], windowsVerbatimArguments: true };
}
