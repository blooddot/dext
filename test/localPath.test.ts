import { resolve } from "node:path";
import { expect, it } from "vitest";
import { uniqueLocalPaths } from "../src/platform/node/localPath.js";

it("keeps the first local spelling and preserves distinct POSIX case", () => {
  const paths = ["Skill", resolve("Skill"), "skill", "other"];
  expect(uniqueLocalPaths(paths)).toEqual(process.platform === "win32" ? ["Skill", "other"] : ["Skill", "skill", "other"]);
});

it.skipIf(process.platform !== "win32")("deduplicates UNC spellings while keeping different shares", () => {
  const paths = ["//server/share/Skill", "\\\\SERVER\\Share\\skill", "//server/other/Skill"];
  expect(uniqueLocalPaths(paths)).toEqual([paths[0], paths[2]]);
});
