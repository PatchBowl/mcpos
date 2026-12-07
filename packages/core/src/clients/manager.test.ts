import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CatalogEntry } from "@mcpos/catalog-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dataDir, type PathEnv } from "../paths.ts";
import { openStore, type Store } from "../store/index.ts";
import { removeTestDir } from "../testing/remove-dir.ts";
import {
  ClientManager,
  launcherCommand,
  UnknownClientError,
  UnknownServerError,
} from "./manager.ts";
import { BACKUPS_KEPT } from "./state.ts";

const entries = ["git", "github", "time"].map((id) => ({ id }) as CatalogEntry);
const posixOnly = process.platform === "win32" ? it.skip : it;

let root: string;
let home: string;
let store: Store;
let manager: ClientManager;
let pathEnv: PathEnv;

const cursorFile = () => join(home, ".cursor", "mcp.json");
const windsurfFile = () => join(home, ".codeium", "windsurf", "mcp_config.json");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mcpos-clients-"));
  home = join(root, "home");
  mkdirSync(home);
  pathEnv = {
    platform: process.platform,
    home,
    env: { APPDATA: join(home, "AppData", "Roaming"), XDG_CONFIG_HOME: join(home, ".config") },
  };
  // The usual data directory for this home, so entries need no MCPOS_DATA_DIR.
  const data = dataDir(pathEnv);
  store = openStore(join(data, "mcpos.db"));
  manager = new ClientManager({
    store,
    dataDir: data,
    entries: () => entries,
    pathEnv,
    command: "/opt/mcpos/mcpos",
  });
});

afterEach(async () => {
  store.close();
  await removeTestDir(root);
});

describe("status", () => {
  it("finds nothing in an empty home", () => {
    expect(manager.status().filter((s) => s.detected)).toEqual([]);
  });

  it("detects a client by its folder and enables it", () => {
    mkdirSync(join(home, ".cursor"));
    const cursor = manager.status().find((s) => s.id === "cursor");
    expect(cursor).toMatchObject({
      detected: true,
      enabled: true,
      configPath: cursorFile(),
      pathSource: "default",
    });
  });

  it("prefers a config file that exists among the candidates", () => {
    mkdirSync(join(home, ".codeium", "windsurf"), { recursive: true });
    writeFileSync(windsurfFile(), "{}");
    expect(manager.status().find((s) => s.id === "windsurf")).toMatchObject({
      configPath: windsurfFile(),
      pathSource: "found",
    });
  });
});

describe("install, sync and uninstall", () => {
  beforeEach(() => {
    mkdirSync(join(home, ".cursor"));
    writeFileSync(
      cursorFile(),
      `${JSON.stringify({ mcpServers: { mine: { command: "x" } } }, null, 2)}\n`,
    );
  });

  it("writes the launcher entry, backs up first, and remembers the server", async () => {
    const [result] = await manager.install(["github"]);
    expect(result).toMatchObject({
      client: "cursor",
      status: "written",
      changes: [{ kind: "add", key: "mcpos-github" }],
    });
    expect(readJson(cursorFile()).mcpServers).toEqual({
      mine: { command: "x" },
      "mcpos-github": { command: "/opt/mcpos/mcpos", args: ["run", "github"] },
    });
    expect(manager.installed.list()).toEqual(["github"]);
    const [backup] = manager.backups.list("cursor");
    expect(backup).toMatchObject({ id: result?.backupId, existed: true, reason: "sync" });
    expect(manager.backups.content(backup?.id as number)).toContain('"mine"');
  });

  it("shows a diff and changes nothing on a dry run", async () => {
    const before = readFileSync(cursorFile(), "utf8");
    const [result] = await manager.install(["github"], { dryRun: true });
    expect(result?.status).toBe("planned");
    expect(result?.diff).toContain('+    "mcpos-github": {');
    expect(readFileSync(cursorFile(), "utf8")).toBe(before);
    expect(manager.installed.list()).toEqual([]);
    expect(manager.backups.list()).toEqual([]);
  });

  it("writes nothing and takes no backup when already in sync", async () => {
    await manager.install(["github"]);
    const [again] = await manager.sync();
    expect(again?.status).toBe("unchanged");
    expect(manager.backups.list()).toHaveLength(1);
  });

  it("puts back an entry the user edited", async () => {
    await manager.install(["github"]);
    const config = readJson(cursorFile());
    config.mcpServers["mcpos-github"].command = "something-else";
    writeFileSync(cursorFile(), JSON.stringify(config));
    const [result] = await manager.sync();
    expect(result?.changes).toEqual([{ kind: "update", key: "mcpos-github", serverId: "github" }]);
    expect(readJson(cursorFile()).mcpServers["mcpos-github"].command).toBe("/opt/mcpos/mcpos");
  });

  it("removes the entry on uninstall and keeps the user's", async () => {
    await manager.install(["github", "time"]);
    await manager.uninstall(["github"]);
    expect(Object.keys(readJson(cursorFile()).mcpServers)).toEqual(["mine", "mcpos-time"]);
    expect(manager.installed.list()).toEqual(["time"]);
  });

  it("refuses servers outside the catalogue and servers not installed", async () => {
    await expect(manager.install(["nope"])).rejects.toThrow(UnknownServerError);
    await expect(manager.uninstall(["github"])).rejects.toThrow(/not installed: github/);
  });

  it("refuses an unknown client", async () => {
    await expect(manager.sync({ clients: ["notepad"] })).rejects.toThrow(UnknownClientError);
  });

  it("reports a client it cannot find when it is named", async () => {
    const [result] = await manager.sync({ clients: ["zed"] });
    expect(result).toMatchObject({ client: "zed", status: "error" });
    expect(result?.error).toMatch(/mcpos clients enable zed --path/);
  });

  it("leaves a broken config alone and still writes the other clients", async () => {
    mkdirSync(join(home, ".codeium", "windsurf"), { recursive: true });
    writeFileSync(windsurfFile(), "{ not json");
    const results = await manager.install(["git"]);
    const windsurf = results.find((r) => r.client === "windsurf");
    expect(windsurf?.status).toBe("error");
    expect(windsurf?.error).toMatch(/not valid JSON/);
    expect(readFileSync(windsurfFile(), "utf8")).toBe("{ not json");
    expect(results.find((r) => r.client === "cursor")?.status).toBe("written");
  });

  posixOnly("keeps the file's permissions", async () => {
    chmodSync(cursorFile(), 0o640);
    await manager.install(["git"]);
    expect(statSync(cursorFile()).mode & 0o777).toBe(0o640);
  });

  posixOnly("writes through a symlinked config and keeps the link", async () => {
    const real = join(root, "dotfiles", "cursor-mcp.json");
    mkdirSync(join(root, "dotfiles"));
    writeFileSync(real, readFileSync(cursorFile()));
    await removeTestDir(cursorFile());
    symlinkSync(real, cursorFile());
    const [result] = await manager.install(["git"]);
    expect(result?.path).toBe(realpathSync(real));
    expect(lstatSync(cursorFile()).isSymbolicLink()).toBe(true);
    expect(readJson(real).mcpServers["mcpos-git"]).toBeDefined();
  });

  it("keeps the newest backups only", async () => {
    for (let i = 0; i < BACKUPS_KEPT + 3; i++) {
      writeFileSync(cursorFile(), `{"mcpServers": {"n${i}": {}}}`);
      await manager.install(["git"]);
    }
    expect(manager.backups.list("cursor")).toHaveLength(BACKUPS_KEPT);
  });
});

describe("enable and disable", () => {
  it("writes to a config file the user names, found or not", async () => {
    const custom = join(root, "elsewhere", "zed.json");
    expect(manager.enable("zed", custom)).toMatchObject({
      enabled: true,
      configPath: custom,
      pathSource: "custom",
    });
    const [result] = await manager.install(["git"]);
    expect(result).toMatchObject({ client: "zed", status: "written" });
    expect(readJson(custom).context_servers["mcpos-git"]).toBeDefined();
  });

  it("takes mcpOS's entries out of a client it stops managing", async () => {
    mkdirSync(join(home, ".cursor"));
    await manager.install(["git"]);
    const result = await manager.disable("cursor");
    expect(result.changes).toEqual([{ kind: "remove", key: "mcpos-git", serverId: "git" }]);
    expect(readJson(cursorFile()).mcpServers).toEqual({});
    expect(manager.statusOf(manager.adapter("cursor")).enabled).toBe(false);
    expect(await manager.sync()).toEqual([]);
  });

  it("changes nothing when disabling on a dry run", async () => {
    mkdirSync(join(home, ".cursor"));
    await manager.install(["git"]);
    const result = await manager.disable("cursor", { dryRun: true });
    expect(result.status).toBe("planned");
    expect(manager.statusOf(manager.adapter("cursor")).enabled).toBe(true);
  });
});

describe("restore", () => {
  beforeEach(() => {
    mkdirSync(join(home, ".cursor"));
    mkdirSync(join(home, ".codeium", "windsurf"), { recursive: true });
    writeFileSync(cursorFile(), '{"mcpServers": {"mine": {"command": "x"}}}\n');
  });

  it("undoes the last sync across every client it touched", async () => {
    await manager.install(["git"]);
    const results = await manager.restore();
    expect(results.map((r) => [r.client, r.status])).toEqual([
      ["cursor", "restored"],
      ["windsurf", "restored"],
    ]);
    expect(readFileSync(cursorFile(), "utf8")).toBe('{"mcpServers": {"mine": {"command": "x"}}}\n');
    // Windsurf had no config before mcpOS wrote one, so restoring removes it.
    expect(() => statSync(windsurfFile())).toThrow();
  });

  it("is safe to run twice", async () => {
    await manager.install(["git"]);
    await manager.restore({ client: "cursor" });
    const [again] = await manager.restore({ client: "cursor" });
    expect(again?.status).toBe("unchanged");
  });

  it("backs up the current file first, so a restore can be undone", async () => {
    await manager.install(["git"]);
    const [restored] = await manager.restore({ client: "cursor" });
    const safety = manager.backups.get(restored?.backupId as number);
    expect(safety?.reason).toBe("restore");
    await manager.restore({ backupId: safety?.id as number });
    expect(readJson(cursorFile()).mcpServers["mcpos-git"]).toBeDefined();
  });

  it("shows the diff and changes nothing on a dry run", async () => {
    await manager.install(["git"]);
    const [planned] = await manager.restore({ client: "cursor", dryRun: true });
    expect(planned?.status).toBe("planned");
    expect(planned?.diff).toContain('-    "mcpos-git"');
    expect(readJson(cursorFile()).mcpServers["mcpos-git"]).toBeDefined();
  });

  it("says so when there is nothing to restore", async () => {
    await expect(manager.restore()).rejects.toThrow(/nothing to restore/);
    await expect(manager.restore({ client: "cursor" })).rejects.toThrow(/no backup/);
    await expect(manager.restore({ backupId: 99 })).rejects.toThrow(/no backup 99/);
  });
});

describe("launch entries", () => {
  it("carry a custom data directory and port so `mcpos run` finds the service", () => {
    const custom = new ClientManager({
      store,
      dataDir: join(root, "data"),
      entries: () => entries,
      pathEnv: { ...pathEnv, env: { ...pathEnv.env, MCPOS_PORT: "7444" } },
      command: "mcpos",
    });
    expect(custom.launch("git")).toEqual({
      command: "mcpos",
      args: ["run", "git"],
      env: { MCPOS_DATA_DIR: join(root, "data"), MCPOS_PORT: "7444" },
    });
  });

  it("use the compiled binary's own path, else mcpos on the PATH", () => {
    expect(launcherCommand("/usr/local/bin/mcpos")).toBe("/usr/local/bin/mcpos");
    expect(launcherCommand("C:\\Tools\\mcpos.exe")).toBe("C:\\Tools\\mcpos.exe");
    expect(launcherCommand("/Users/ada/.bun/bin/bun")).toBe("mcpos");
  });
});
