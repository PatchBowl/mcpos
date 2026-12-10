import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDir, type PathEnv } from "@mcpos/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTestDir } from "../../core/src/testing/remove-dir.ts";
import { type CliDeps, run } from "./main.ts";

let root: string;
let home: string;
let deps: CliDeps;

const cursorFile = () => join(home, ".cursor", "mcp.json");
const cli = (...argv: string[]) => run(argv, deps);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mcpos-cli-clients-"));
  home = join(root, "home");
  mkdirSync(home);
  const pathEnv: PathEnv = {
    platform: process.platform,
    home,
    env: { APPDATA: join(home, "AppData", "Roaming"), XDG_CONFIG_HOME: join(home, ".config") },
  };
  deps = { dataDir: dataDir(pathEnv), pathEnv, launcher: "/opt/mcpos/mcpos" };
});

afterEach(async () => {
  await removeTestDir(root);
});

describe("clients", () => {
  it("lists every client, and says when none is found", async () => {
    const result = await cli("clients");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      'Installed servers: none yet (add one with "mcpos install <id>")',
    );
    for (const id of [
      "claude-desktop",
      "claude-code",
      "cursor",
      "cline",
      "windsurf",
      "zed",
      "vscode",
    ]) {
      expect(result.stdout).toMatch(new RegExp(`^${id}\\s+not found`, "m"));
    }
  });

  it("shows a found client and whether it is in sync", async () => {
    mkdirSync(join(home, ".cursor"));
    expect((await cli("clients")).stdout).toMatch(
      /^cursor\s+in sync\s+~[/\\]\.cursor[/\\]mcp\.json/m,
    );
    await cli("install", "time");
    writeFileSync(cursorFile(), "{}");
    expect((await cli("clients")).stdout).toMatch(/^cursor\s+1 to change/m);
  });

  it("writes to a config file the user names", async () => {
    const custom = join(root, "zed-settings.json");
    const enabled = await cli("clients", "enable", "zed", "--path", custom);
    expect(enabled.stdout).toContain("Zed is on");
    await cli("install", "time");
    expect(JSON.parse(readFileSync(custom, "utf8")).context_servers["mcpos-time"]).toEqual({
      command: "/opt/mcpos/mcpos",
      args: ["run", "time"],
    });
  });

  it("disables a client and takes its entries out", async () => {
    mkdirSync(join(home, ".cursor"));
    await cli("install", "time");
    const result = await cli("clients", "disable", "cursor");
    expect(result.stdout).toContain("Cursor: removed mcpos-time");
    expect(result.stdout).toContain("Cursor is off");
    expect((await cli("clients")).stdout).toMatch(/^cursor\s+off/m);
  });

  it("refuses an unknown client", async () => {
    const result = await cli("clients", "enable", "notepad");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('unknown client "notepad"');
  });
});

describe("install, uninstall and sync", () => {
  beforeEach(() => {
    mkdirSync(join(home, ".cursor"));
    writeFileSync(cursorFile(), '{\n  "mcpServers": {\n    "mine": { "command": "x" }\n  }\n}\n');
  });

  it("shows the diff on a dry run and writes nothing", async () => {
    const before = readFileSync(cursorFile(), "utf8");
    const result = await cli("install", "github", "--dry-run");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Cursor: would add mcpos-github");
    expect(result.stdout).toContain('+    "mcpos-github": {');
    expect(result.stdout).toContain("Dry run: nothing was written.");
    expect(readFileSync(cursorFile(), "utf8")).toBe(before);
  });

  it("installs into the found clients and says what the server still needs", async () => {
    const result = await cli("install", "github");
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/Cursor: added mcpos-github \(~[/\\]\.cursor[/\\]mcp\.json\)/);
    expect(result.stdout).toContain('"mcpos restore" undoes it');
    expect(result.stdout).toContain("mcpos secrets set github GITHUB_PERSONAL_ACCESS_TOKEN");
    const config = JSON.parse(readFileSync(cursorFile(), "utf8"));
    expect(config.mcpServers.mine).toEqual({ command: "x" });
    expect(config.mcpServers["mcpos-github"]).toEqual({
      command: "/opt/mcpos/mcpos",
      args: ["run", "github"],
    });
  });

  it("asks for a path-list setting by name", async () => {
    const result = await cli("install", "filesystem");
    expect(result.stdout).toContain("mcpos settings set filesystem ALLOWED_DIRECTORIES <paths>");
  });

  it("reports in sync on a second sync", async () => {
    await cli("install", "time");
    expect((await cli("sync")).stdout).toContain("Cursor: already in sync");
  });

  it("uninstalls", async () => {
    await cli("install", "time");
    const result = await cli("uninstall", "time");
    expect(result.stdout).toContain("Cursor: removed mcpos-time");
    expect(Object.keys(JSON.parse(readFileSync(cursorFile(), "utf8")).mcpServers)).toEqual([
      "mine",
    ]);
  });

  it("limits a sync to the clients named", async () => {
    mkdirSync(join(home, ".codeium", "windsurf"), { recursive: true });
    const result = await cli("install", "time", "--client", "windsurf");
    expect(result.stdout).toContain("Windsurf: added mcpos-time");
    expect(result.stdout).not.toContain("Cursor");
  });

  it("exits 1 and names the file when a config cannot be read", async () => {
    writeFileSync(cursorFile(), "{ nope");
    const result = await cli("install", "time");
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/Cursor: .*mcp\.json is not valid JSON/);
  });

  it("refuses servers outside the catalogue", async () => {
    const result = await cli("install", "not-a-server");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not in the catalogue: not-a-server");
  });

  it("gives usage errors for missing arguments", async () => {
    expect((await cli("install")).code).toBe(2);
    expect((await cli("uninstall")).code).toBe(2);
    expect((await cli("sync", "extra")).code).toBe(2);
    expect((await cli("clients", "frobnicate")).code).toBe(2);
  });
});

describe("restore", () => {
  it("says so when there is nothing to restore", async () => {
    const result = await cli("restore");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("nothing to restore");
    expect((await cli("restore", "--list")).stdout).toBe("No backups yet.\n");
  });

  it("lists backups and undoes the last sync", async () => {
    mkdirSync(join(home, ".cursor"));
    writeFileSync(cursorFile(), '{"mcpServers": {}}\n');
    await cli("install", "time");
    const list = await cli("restore", "--list");
    expect(list.stdout).toMatch(/^1\s+cursor\s+\S+ \S+\s+sync\s+~[/\\]\.cursor[/\\]mcp\.json/m);

    const dry = await cli("restore", "--dry-run");
    expect(dry.stdout).toContain("Cursor: would put back the copy from");
    expect(dry.stdout).toContain('-    "mcpos-time": {');

    const result = await cli("restore");
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(
      /Cursor: put back the copy from .*; the file before this is backup 2/,
    );
    expect(readFileSync(cursorFile(), "utf8")).toBe('{"mcpServers": {}}\n');
  });

  it("rejects a bad backup number", async () => {
    expect((await cli("restore", "--backup", "x")).code).toBe(2);
    expect((await cli("restore", "--backup", "7")).stderr).toContain("no backup 7");
  });
});
