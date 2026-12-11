import { mkdirSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { catalogEntrySchema } from "@mcpos/catalog-schema";
import {
  memoryKeyProvider,
  type PathEnv,
  type RunningService,
  ServiceClient,
  ServiceUnavailableError,
  startService,
} from "@mcpos/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTestDir } from "../../core/src/testing/remove-dir.ts";
import { type CliDeps, run } from "./main.ts";

const fixture = resolve(import.meta.dirname, "../../core/src/launcher/fixtures/mcp-server.ts");

const fixtureEntry = catalogEntrySchema.parse({
  id: "fixture",
  name: "Fixture",
  description: "test server",
  category: "other",
  source: { type: "github", repo: "patchbowl/test", version: "v1" },
  runtime: { command: process.execPath, args: [fixture] },
  license: "MIT",
  settings: [{ key: "DEMO_MODE", description: "fixture behaviour", default: "ok" }],
});

let root: string;
let service: RunningService;
let deps: CliDeps;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mcpos-cli-health-"));
  const home = join(root, "home");
  mkdirSync(home);
  const pathEnv: PathEnv = {
    platform: process.platform,
    home,
    env: { PATH: process.env.PATH, HOME: home, APPDATA: join(home, "AppData", "Roaming") },
  };
  const dataDir = join(root, "data");
  service = await startService({
    dataDir,
    port: 0,
    keyProvider: memoryKeyProvider(),
    entries: [fixtureEntry],
  });
  deps = {
    dataDir,
    pathEnv,
    launcher: "mcpos",
    connect: async () => new ServiceClient(service.url, service.token),
  };
});

afterEach(async () => {
  await service.stop();
  await removeTestDir(root);
});

const cli = (...argv: string[]) => run(argv, deps);

describe("test", () => {
  it("runs the handshake and lists the tools", async () => {
    const result = await cli("test", "fixture");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("fixture passed: fixture-server 1.2.3, MCP 2025-11-25");
    expect(result.stdout).toMatch(/initialize answered in \d+ms; 3 tools listed by \d+ms/);
    expect(result.stdout).toMatch(/^ {2}get_time\s+Current time in a time zone\.$/m);
    expect(result.stdout).toMatch(/^ {2}no_description$/m);
  });

  it("explains a failure with the server's stderr", async () => {
    await (await deps.connect?.())?.setSetting("fixture", "DEMO_MODE", "crash");
    const result = await cli("test", "fixture");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("fixture failed the test: the server exited (code 2)");
    expect(result.stderr).toContain("  fatal: cannot reach upstream API");
  });

  it("prints JSON on request", async () => {
    const result = await cli("test", "fixture", "--json");
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, serverId: "fixture" });
  });

  it("checks its arguments", async () => {
    expect((await cli("test")).code).toBe(2);
    expect((await cli("test", "fixture", "--timeout", "soon")).code).toBe(2);
  });
});

describe("status", () => {
  it("says when nothing has run", async () => {
    expect((await cli("status")).stdout).toContain("Nothing installed or run yet.");
  });

  it("shows each server's state, then one server in detail", async () => {
    await cli("test", "fixture");
    const table = await cli("status");
    expect(table.stdout).toMatch(
      /^SERVER\s+STATE\s+UPTIME\s+LAST START\s+EXIT\s+CRASHES 24H\/ALL$/m,
    );
    expect(table.stdout).toMatch(/^fixture\s+stopped\s+-\s+\S+ \S+\s+0\s+0\/0$/m);

    const detail = await cli("status", "fixture");
    expect(detail.stdout).toContain("fixture: stopped (not installed)");
    expect(detail.stdout).toContain("Crashes:      0 in the last 24 hours, 0 in all (1 run)");
    expect(detail.stdout).toContain("[mcpos] test: 3 tool(s) listed");
  });

  it("prints JSON on request", async () => {
    const result = await cli("status", "fixture", "--json");
    expect(JSON.parse(result.stdout)).toMatchObject({ serverId: "fixture", state: "never" });
  });

  it("needs the service", async () => {
    deps.connect = async () => {
      throw new ServiceUnavailableError();
    };
    const result = await cli("status");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("mcpOS is not running");
  });
});

describe("doctor", () => {
  it("passes with warnings only on a fresh install", async () => {
    const result = await cli("doctor");
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^ok {4}mcpOS service\s+running \(/m);
    expect(result.stdout).toMatch(/^warn {2}AI clients\s+no AI clients found to write to$/m);
    expect(result.stdout).toMatch(/fix: mcpos clients enable <client> --path <file>/);
    expect(result.stdout.trimEnd().endsWith("1 warning.")).toBe(true);
  });

  it("fails, with the fix, when the service is down and servers are installed", async () => {
    mkdirSync(join(deps.pathEnv?.home as string, ".cursor"));
    await cli("install", "time");
    deps.connect = async () => {
      throw new ServiceUnavailableError();
    };
    const result = await cli("doctor");
    expect(result.code).toBe(1);
    expect(result.stdout).toMatch(/^FAIL {2}mcpOS service\s+not running/m);
    expect(result.stdout).toMatch(/fix: mcpos serve$/m);
  });

  it("prints JSON on request", async () => {
    const checks = JSON.parse((await cli("doctor", "--json")).stdout);
    expect(checks.find((c: { id: string }) => c.id === "service")).toMatchObject({ status: "ok" });
  });
});
