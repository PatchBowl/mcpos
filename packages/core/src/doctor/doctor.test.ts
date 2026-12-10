import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CatalogEntry, catalogEntrySchema } from "@mcpos/catalog-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClientManager } from "../clients/manager.ts";
import { dataDir as defaultDataDir, type PathEnv } from "../paths.ts";
import { openStore, type Store } from "../store/index.ts";
import { RunsRepo } from "../store/runs.ts";
import { SettingsRepo } from "../store/settings.ts";
import { removeTestDir } from "../testing/remove-dir.ts";
import { memoryKeyProvider, Vault } from "../vault/index.ts";
import { type Check, type DoctorDeps, runDoctor } from "./index.ts";

const posixOnly = process.platform === "win32" ? it.skip : it;

const entry = (id: string, command: string, extra: Record<string, unknown> = {}): CatalogEntry =>
  catalogEntrySchema.parse({
    id,
    name: id.toUpperCase(),
    description: "test server",
    category: "other",
    source: { type: "github", repo: "patchbowl/test", version: "v1" },
    runtime: { command, args: [] },
    license: "MIT",
    ...extra,
  });

const ENTRIES = [
  entry("plain", process.execPath),
  entry("needs", process.execPath, {
    secrets: [{ key: "API_TOKEN", description: "t", type: "token" }],
    settings: [{ key: "ROOT", description: "r", type: "path", required: true }],
  }),
  entry("absent", "mcpos-test-no-such-command"),
  entry("boxed", "docker"),
];

let root: string;
let home: string;
let data: string;
let store: Store;
let manager: ClientManager;
let pathEnv: PathEnv;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mcpos-doctor-"));
  home = join(root, "home");
  mkdirSync(home);
  pathEnv = {
    platform: process.platform,
    home,
    env: { PATH: dirname(process.execPath), HOME: home, APPDATA: join(home, "AppData", "Roaming") },
  };
  data = defaultDataDir(pathEnv);
  store = openStore(join(data, "mcpos.db"));
  manager = new ClientManager({
    store,
    dataDir: data,
    entries: () => ENTRIES,
    pathEnv,
    command: "mcpos",
  });
});

afterEach(async () => {
  store.close();
  await removeTestDir(root);
});

function doctor(extra: Partial<DoctorDeps> = {}): Promise<Check[]> {
  return runDoctor({
    dataDir: data,
    store,
    manager,
    entries: ENTRIES,
    service: async () => ({ running: true, version: "0.0.0", keySource: "memory" }),
    env: pathEnv.env,
    platform: process.platform,
    exec: async () => 0,
    health: { host: "test-host", isAlive: () => true },
    ...extra,
  });
}

const byId = (checks: Check[], id: string) => checks.find((c) => c.id === id);

describe("runDoctor", () => {
  it("is all clear with nothing installed and the service up", async () => {
    const checks = await doctor();
    expect(byId(checks, "service")?.status).toBe("ok");
    expect(byId(checks, "installed")).toMatchObject({ status: "ok", detail: "none yet" });
    expect(byId(checks, "clients")?.status).toBe("warn");
    expect(checks.filter((c) => c.status === "fail")).toEqual([]);
  });

  it("fails on a stopped service once something is installed", async () => {
    mkdirSync(join(home, ".cursor"));
    await manager.install(["plain"]);
    const checks = await doctor({ service: async () => ({ running: false }) });
    expect(byId(checks, "service")).toMatchObject({ status: "fail", fix: "mcpos serve" });
  });

  it("names a missing runtime and who needs it", async () => {
    mkdirSync(join(home, ".cursor"));
    await manager.install(["absent", "plain"]);
    const checks = await doctor();
    expect(byId(checks, "runtime:mcpos-test-no-such-command")).toMatchObject({
      status: "fail",
      detail: "not found; needed by absent",
    });
    expect(byId(checks, `runtime:${process.execPath}`)?.status).toBe("ok");
  });

  posixOnly("checks that Docker is answering", async () => {
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "docker"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "docker"), 0o755);
    mkdirSync(join(home, ".cursor"));
    await manager.install(["boxed"]);
    const env = { ...pathEnv.env, PATH: bin };
    expect(byId(await doctor({ env, exec: async () => 0 }), "docker-daemon")).toBeUndefined();
    expect(byId(await doctor({ env, exec: async () => 1 }), "docker-daemon")).toMatchObject({
      status: "fail",
      detail: "Docker is installed but not answering; boxed cannot start",
    });
  });

  it("lists the commands for missing secrets and settings", async () => {
    mkdirSync(join(home, ".cursor"));
    await manager.install(["needs"]);
    let check = byId(await doctor(), "inputs:needs");
    expect(check?.status).toBe("fail");
    expect(check?.fix).toBe(
      "mcpos secrets set needs API_TOKEN\nmcpos settings set needs ROOT <value>",
    );

    const vault = await Vault.open(store, memoryKeyProvider());
    await vault.set("needs", "API_TOKEN", "value-123");
    new SettingsRepo(store).set("needs", "ROOT", "/srv");
    const checks = await doctor();
    check = byId(checks, "inputs:needs");
    expect(check).toBeUndefined();
    expect(byId(checks, "inputs")?.status).toBe("ok");
  });

  it("spots client entries edited, removed or left behind outside mcpOS", async () => {
    mkdirSync(join(home, ".cursor"));
    await manager.install(["plain"]);
    expect(byId(await doctor(), "client:cursor")?.status).toBe("ok");
    writeFileSync(
      join(home, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: { "mcpos-plain": { command: "edited", args: [] }, "mcpos-gone": {} },
      }),
    );
    expect(byId(await doctor(), "client:cursor")).toMatchObject({
      status: "warn",
      detail:
        "out of sync: mcpos-plain edited outside mcpOS; mcpos-gone left over from servers no longer installed",
      fix: "mcpos sync --client cursor",
    });
  });

  it("fails on a client config it cannot read", async () => {
    mkdirSync(join(home, ".cursor"));
    writeFileSync(join(home, ".cursor", "mcp.json"), "{ nope");
    expect(byId(await doctor(), "client:cursor")?.status).toBe("fail");
  });

  it("reports recent crashes with the reason", async () => {
    mkdirSync(join(home, ".cursor"));
    await manager.install(["plain"]);
    const runs = new RunsRepo(store);
    const run = runs.create("plain", "x");
    runs.appendLogs(run.id, [{ stream: "stderr", line: "fatal: bad token" }]);
    runs.finished(run.id, { exitCode: 1 });
    expect(byId(await doctor(), "crashes:plain")).toMatchObject({
      status: "warn",
      detail: "1 crash in the last 24 hours, now crashed; last: fatal: bad token",
      fix: "mcpos logs plain",
    });
  });

  it("warns about servers that left the catalogue", async () => {
    manager.installed.add(["retired"]);
    expect(byId(await doctor(), "installed")).toMatchObject({
      status: "warn",
      detail: "no longer in the catalogue: retired",
    });
  });

  it("passes on a catalogue warning", async () => {
    expect(byId(await doctor({ catalogWarning: "cache unreadable" }), "catalogue")?.status).toBe(
      "warn",
    );
  });

  posixOnly("warns when the data directory is readable by others", async () => {
    expect(byId(await doctor(), "permissions")?.status).toBe("ok");
    chmodSync(data, 0o755);
    expect(byId(await doctor(), "permissions")?.detail).toMatch(/is 755, expected 700/);
  });
});
