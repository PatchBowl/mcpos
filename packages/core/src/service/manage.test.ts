import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type CatalogEntry, catalogEntrySchema } from "@mcpos/catalog-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PathEnv } from "../paths.ts";
import { removeTestDir } from "../testing/remove-dir.ts";
import { memoryKeyProvider } from "../vault/index.ts";
import { type RunningService, startService } from "./server.ts";
import { LoginCodes } from "./ui.ts";

const fixture = resolve(import.meta.dirname, "../launcher/fixtures/mcp-server.ts");

const entry = (id: string, extra: Record<string, unknown> = {}): CatalogEntry =>
  catalogEntrySchema.parse({
    id,
    name: id.toUpperCase(),
    description: "test server",
    category: "other",
    source: { type: "github", repo: "patchbowl/test", version: "v1" },
    runtime: { command: process.execPath, args: [fixture] },
    license: "MIT",
    ...extra,
  });

let root: string;
let home: string;
let service: RunningService;
let cursorConfig: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mcpos-manage-"));
  home = join(root, "home");
  mkdirSync(join(home, ".cursor"), { recursive: true });
  cursorConfig = join(home, ".cursor", "mcp.json");
  const pathEnv: PathEnv = {
    platform: process.platform,
    home,
    env: { PATH: process.env.PATH, HOME: home, APPDATA: join(home, "AppData", "Roaming") },
  };
  const ui = join(root, "ui");
  mkdirSync(join(ui, "assets"), { recursive: true });
  writeFileSync(join(ui, "index.html"), '<!doctype html><div id="root"></div>');
  writeFileSync(join(ui, "assets", "app-1234.js"), "console.log(1)");
  service = await startService({
    dataDir: join(root, "data"),
    port: 0,
    keyProvider: memoryKeyProvider(),
    entries: [
      entry("fixture", {
        settings: [{ key: "DEMO_MODE", description: "fixture behaviour", default: "ok" }],
      }),
      entry("needs", { secrets: [{ key: "API_TOKEN", description: "t", type: "token" }] }),
    ],
    pathEnv,
    launcher: "mcpos",
    uiAssets: new Map([
      ["/index.html", join(ui, "index.html")],
      ["/assets/app-1234.js", join(ui, "assets", "app-1234.js")],
    ]),
  });
});

afterEach(async () => {
  await service.stop();
  await removeTestDir(root);
});

// biome-ignore lint/suspicious/noExplicitAny: response bodies are checked field by field
const call = async (method: string, path: string, body?: unknown): Promise<any> => {
  const res = await fetch(`${service.url}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${service.token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, ...(text ? JSON.parse(text) : {}) };
};

const cursor = () => JSON.parse(readFileSync(cursorConfig, "utf8"));

describe("web UI", () => {
  it("serves the page with security headers, and assets with long caching", async () => {
    const page = await fetch(`${service.url}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<div id="root">');
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(page.headers.get("cache-control")).toBe("no-store");

    const asset = await fetch(`${service.url}/assets/app-1234.js`);
    expect(asset.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(asset.headers.get("cache-control")).toContain("immutable");
  });

  it("answers unknown paths and API routes with JSON 404s", async () => {
    expect((await fetch(`${service.url}/nope.js`)).status).toBe(404);
    expect(await call("GET", "/api/nope")).toMatchObject({ status: 404, error: "not found" });
  });

  it("trades a one-time code for the token", async () => {
    const unsigned = await fetch(`${service.url}/api/ui/code`, { method: "POST" });
    expect(unsigned.status).toBe(401);

    const { code } = await call("POST", "/api/ui/code");
    const redeem = () =>
      fetch(`${service.url}/api/ui/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
    const first = await redeem();
    expect(await first.json()).toEqual({ token: service.token });
    const second = await redeem();
    expect(second.status).toBe(401);
    expect(((await second.json()) as { error: string }).error).toContain('run "mcpos ui" again');
  });

  it("lists the catalogue with what is installed", async () => {
    const body = await call("GET", "/api/catalog");
    expect(body.entries.map((e: CatalogEntry) => e.id)).toEqual(["fixture", "needs"]);
    expect(body).toMatchObject({ installed: [], warning: null });
  });
});

describe("LoginCodes", () => {
  it("expires codes and keeps only a handful", () => {
    let now = 0;
    const codes = new LoginCodes(1000, () => now);
    const old = codes.issue();
    now = 1001;
    expect(codes.redeem(old)).toBe(false);
    const many = Array.from({ length: 25 }, () => codes.issue());
    expect(codes.redeem(many[0] as string)).toBe(false);
    expect(codes.redeem(many[24] as string)).toBe(true);
    expect(codes.redeem("made-up")).toBe(false);
  });
});

describe("management", () => {
  it("installs and uninstalls through the client configs", async () => {
    const installed = await call("POST", "/api/installed", { ids: ["fixture"] });
    expect(installed.installed).toEqual(["fixture"]);
    expect(installed.results).toEqual([
      expect.objectContaining({ client: "cursor", status: "written" }),
    ]);
    expect(Object.keys(cursor().mcpServers)).toEqual(["mcpos-fixture"]);

    const removed = await call("DELETE", "/api/installed/fixture");
    expect(removed.installed).toEqual([]);
    expect(cursor().mcpServers).toEqual({});
  });

  it("previews without writing", async () => {
    const preview = await call("POST", "/api/installed", { ids: ["fixture"], dryRun: true });
    expect(preview.results[0]).toMatchObject({ status: "planned" });
    expect(preview.results[0].diff).toContain('+    "mcpos-fixture"');
    expect(preview.installed).toEqual([]);
  });

  it("shows a client changed outside mcpOS, syncs it, and restores the backup", async () => {
    await call("POST", "/api/installed", { ids: ["fixture"] });
    const config = cursor();
    config.mcpServers["mcpos-fixture"].command = "edited";
    config.mcpServers.mine = { command: "node" };
    writeFileSync(cursorConfig, JSON.stringify(config));

    const { clients } = await call("GET", "/api/clients");
    expect(clients.find((c: { id: string }) => c.id === "cursor")).toMatchObject({
      enabled: true,
      detected: true,
    });
    const plan = await call("POST", "/api/clients/sync", { dryRun: true });
    expect(plan.results[0]).toMatchObject({
      status: "planned",
      changes: [{ kind: "update", key: "mcpos-fixture" }],
    });

    const synced = await call("POST", "/api/clients/sync", {});
    expect(synced.results[0].status).toBe("written");
    expect(cursor().mcpServers.mine).toEqual({ command: "node" });
    expect(cursor().mcpServers["mcpos-fixture"].command).toBe("mcpos");

    const { backups } = await call("GET", "/api/backups?client=cursor");
    const beforeSync = backups[0];
    const restored = await call("POST", "/api/restore", { backupId: beforeSync.id });
    expect(restored.results[0].status).toBe("restored");
    expect(cursor().mcpServers["mcpos-fixture"].command).toBe("edited");
  });

  it("enables a client at a chosen path and disables it again", async () => {
    const path = join(home, "custom", "zed.json");
    const enabled = await call("POST", "/api/clients/zed/enable", { path });
    expect(enabled.client).toMatchObject({ id: "zed", enabled: true, configPath: path });
    const disabled = await call("POST", "/api/clients/zed/disable", {});
    expect(disabled.result).toMatchObject({ client: "zed" });
    const { clients } = await call("GET", "/api/clients");
    expect(clients.find((c: { id: string }) => c.id === "zed").enabled).toBe(false);
  });

  it("explains bad requests", async () => {
    expect(await call("POST", "/api/installed", { ids: [] })).toMatchObject({ status: 400 });
    expect(await call("POST", "/api/installed", { ids: ["nope"] })).toMatchObject({ status: 400 });
    expect(await call("DELETE", "/api/installed/fixture")).toMatchObject({
      status: 400,
      error: "not installed: fixture",
    });
    expect(await call("POST", "/api/clients/nope/enable", {})).toMatchObject({ status: 404 });
    expect(await call("POST", "/api/restore", { backupId: 99 })).toMatchObject({ status: 404 });
    expect(await call("POST", "/api/servers/fixture/test", { timeoutSeconds: -1 })).toMatchObject({
      status: 400,
    });
  });

  it("runs doctor", async () => {
    await call("POST", "/api/installed", { ids: ["needs"] });
    const { checks } = await call("GET", "/api/doctor");
    expect(checks.find((c: { id: string }) => c.id === "service")).toMatchObject({ status: "ok" });
    expect(checks.find((c: { id: string }) => c.id === "inputs:needs")).toMatchObject({
      status: "fail",
      fix: "mcpos secrets set needs API_TOKEN",
    });
  });

  it("tests a server over MCP", async () => {
    const result = await call("POST", "/api/servers/fixture/test", { timeoutSeconds: 20 });
    expect(result).toMatchObject({ status: 200, ok: true, server: { name: "fixture-server" } });
    expect(result.tools).toHaveLength(3);
  });
});
