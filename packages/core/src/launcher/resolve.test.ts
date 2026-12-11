import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTestDir } from "../testing/remove-dir.ts";
import { fallbackDirs, resolveCommand } from "./resolve.ts";

const posixOnly = process.platform === "win32" ? it.skip : it;

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "mcpos-resolve-"));
});

afterEach(async () => {
  await removeTestDir(home);
});

function tool(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);
  return path;
}

describe("fallbackDirs", () => {
  it("lists the usual install folders, with the newest nvm Node", () => {
    for (const v of ["v18.20.4", "v22.11.0", "v22.9.1", "system"]) {
      mkdirSync(join(home, ".nvm", "versions", "node", v), { recursive: true });
    }
    const dirs = fallbackDirs(home, "darwin");
    expect(dirs).toContain("/opt/homebrew/bin");
    expect(dirs).toContain(join(home, ".bun", "bin"));
    expect(dirs.at(-1)).toBe(join(home, ".nvm", "versions", "node", "v22.11.0", "bin"));
  });

  it("adds none on Windows", () => {
    expect(fallbackDirs(home, "win32")).toEqual([]);
  });
});

describe("resolveCommand", () => {
  posixOnly("finds a command on the PATH first", () => {
    const path = tool(join(home, "bin"), "npx");
    expect(resolveCommand("npx", { PATH: join(home, "bin"), HOME: home })).toEqual({
      path,
      via: "path",
      childPath: join(home, "bin"),
    });
  });

  posixOnly("falls back to the usual folders when a desktop app's PATH misses it", () => {
    // A name no real install folder has, so only the scratch home can match.
    const path = tool(join(home, ".volta", "bin"), "mcpos-fake-npx");
    const found = resolveCommand("mcpos-fake-npx", { PATH: "/usr/bin:/bin", HOME: home });
    expect(found).toEqual({
      path,
      via: "fallback",
      childPath: [join(home, ".volta", "bin"), "/usr/bin:/bin"].join(delimiter),
    });
  });

  it("returns undefined when the command is nowhere", () => {
    expect(resolveCommand("mcpos-test-no-such-command", { PATH: "", HOME: home })).toBeUndefined();
  });

  it("accepts an absolute path", () => {
    expect(resolveCommand(process.execPath, { PATH: "" })?.path).toBe(process.execPath);
  });
});
