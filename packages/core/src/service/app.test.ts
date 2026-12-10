import type { CatalogEntry } from "@mcpos/catalog-schema";
import { catalogEntrySchema } from "@mcpos/catalog-schema";
import { beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../store/index.ts";
import { RunsRepo } from "../store/runs.ts";
import { SettingsRepo } from "../store/settings.ts";
import { memoryKeyProvider, Vault } from "../vault/index.ts";
import { createApp } from "./app.ts";

const demo: CatalogEntry = catalogEntrySchema.parse({
  id: "demo",
  name: "Demo",
  description: "d",
  category: "other",
  source: { type: "npm", package: "demo", version: "1.0.0" },
  runtime: { command: "npx", args: ["-y", "demo@1.0.0", "${DIRS}"] },
  license: "MIT",
  secrets: [{ key: "TOKEN", description: "t", type: "token" }],
  settings: [{ key: "DIRS", description: "d", type: "path-list", required: true }],
});

const TOKEN = "t".repeat(43);
let app: ReturnType<typeof createApp>;
let vault: Vault;

beforeEach(async () => {
  const store = openStore(":memory:");
  vault = await Vault.open(store, memoryKeyProvider());
  app = createApp({
    vault,
    installed: () => ["demo"],
    health: { isAlive: () => true, host: "test-host" },
    settings: new SettingsRepo(store),
    runs: new RunsRepo(store),
    entries: () => [demo],
    token: TOKEN,
  });
});

// biome-ignore lint/suspicious/noExplicitAny: response bodies are checked field by field
const json = async (res: Response): Promise<any> => res.json();

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(`http://127.0.0.1:7337${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("access", () => {
  it("answers health without a token", async () => {
    const res = await app.request("http://127.0.0.1:7337/api/health");
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ ok: true, keySource: "memory" });
  });

  it("refuses requests without the right token", async () => {
    expect((await app.request("http://127.0.0.1/api/servers/demo/secrets")).status).toBe(401);
    expect(
      (await call("GET", "/api/servers/demo/secrets", undefined, { Authorization: "Bearer nope" }))
        .status,
    ).toBe(401);
  });

  it("refuses any host but localhost, against DNS rebinding", async () => {
    const res = await app.request("http://evil.example:7337/api/health");
    expect(res.status).toBe(403);
    expect((await app.request("http://localhost:7337/api/health")).status).toBe(200);
  });

  it("rejects oversized bodies", async () => {
    const res = await call("PUT", "/api/servers/demo/secrets/TOKEN", { value: "x".repeat(70_000) });
    expect(res.status).toBe(413);
  });
});

describe("secrets", () => {
  it("stores a value and lists it by name only", async () => {
    expect(
      (await call("PUT", "/api/servers/demo/secrets/TOKEN", { value: "ghp_abc" })).status,
    ).toBe(200);
    const res = await call("GET", "/api/servers/demo/secrets");
    const text = await res.text();
    expect(text).not.toContain("ghp_abc");
    expect(JSON.parse(text).secrets[0]).toMatchObject({ key: "TOKEN", set: true, type: "token" });
  });

  it("only accepts secrets the server declares", async () => {
    const res = await call("PUT", "/api/servers/demo/secrets/OTHER", { value: "x" });
    expect(res.status).toBe(400);
    expect((await call("PUT", "/api/servers/nope/secrets/TOKEN", { value: "x" })).status).toBe(404);
  });

  it("rotates and deletes", async () => {
    expect(
      (await call("POST", "/api/servers/demo/secrets/TOKEN/rotate", { value: "v" })).status,
    ).toBe(404);
    await call("PUT", "/api/servers/demo/secrets/TOKEN", { value: "one" });
    expect(
      (await call("POST", "/api/servers/demo/secrets/TOKEN/rotate", { value: "two" })).status,
    ).toBe(200);
    expect((await vault.reveal("demo")).get("TOKEN")).toBe("two");
    expect((await call("DELETE", "/api/servers/demo/secrets/TOKEN")).status).toBe(204);
    expect((await call("DELETE", "/api/servers/demo/secrets/TOKEN")).status).toBe(404);
  });

  it("rejects an empty or missing value", async () => {
    expect((await call("PUT", "/api/servers/demo/secrets/TOKEN", { value: "" })).status).toBe(400);
    expect((await call("PUT", "/api/servers/demo/secrets/TOKEN", {})).status).toBe(400);
  });
});

describe("settings", () => {
  it("validates path lists", async () => {
    expect((await call("PUT", "/api/servers/demo/settings/DIRS", { value: "/a" })).status).toBe(
      400,
    );
    expect(
      (await call("PUT", "/api/servers/demo/settings/DIRS", { value: ["/a", "/b"] })).status,
    ).toBe(200);
    const res = await call("GET", "/api/servers/demo/settings");
    expect((await json(res)).settings[0]).toMatchObject({ key: "DIRS", value: '["/a","/b"]' });
    expect((await call("PUT", "/api/servers/demo/settings/NOPE", { value: "x" })).status).toBe(400);
  });
});

describe("launch and run reports", () => {
  it("refuses to launch with secrets or settings missing", async () => {
    const res = await call("POST", "/api/servers/demo/launch");
    expect(res.status).toBe(409);
    expect((await json(res)).missing).toEqual({ secrets: ["TOKEN"], settings: ["DIRS"] });
  });

  it("returns the plan and records the run through to its exit", async () => {
    await call("PUT", "/api/servers/demo/secrets/TOKEN", { value: "tok-123" });
    await call("PUT", "/api/servers/demo/settings/DIRS", { value: ["/srv"] });
    const plan = await json(await call("POST", "/api/servers/demo/launch"));
    expect(plan).toMatchObject({
      command: "npx",
      args: ["-y", "demo@1.0.0", "/srv"],
      env: { TOKEN: "tok-123" },
    });

    const runId = plan.runId as number;
    expect((await call("POST", `/api/runs/${runId}/started`, { pid: 99 })).status).toBe(204);
    await call("POST", `/api/runs/${runId}/logs`, {
      lines: [
        { stream: "stderr", line: "hello" },
        { stream: "bogus", line: "dropped" },
      ],
    });
    await call("POST", `/api/runs/${runId}/exit`, { exitCode: 2, signal: null });

    const runs = await json(await call("GET", "/api/runs?server=demo"));
    expect(runs.runs[0]).toMatchObject({ id: runId, status: "failed", exitCode: 2, pid: 99 });
    expect(JSON.stringify(runs)).not.toContain("tok-123");
    const logs = await json(await call("GET", `/api/logs?run=${runId}`));
    expect(logs.logs.map((l: { line: string }) => l.line)).toEqual(["hello"]);
  });

  it("answers 404 for an unknown run", async () => {
    expect((await call("POST", "/api/runs/999/started", { pid: 1 })).status).toBe(404);
    expect((await call("POST", "/api/runs/abc/started", { pid: 1 })).status).toBe(400);
  });
});

describe("status", () => {
  const launch = async () => {
    await call("PUT", "/api/servers/demo/secrets/TOKEN", { value: "tok-123" });
    await call("PUT", "/api/servers/demo/settings/DIRS", { value: ["/srv"] });
    return (await json(await call("POST", "/api/servers/demo/launch"))).runId as number;
  };

  it("lists installed servers, including ones that never ran", async () => {
    const body = await json(await call("GET", "/api/status"));
    expect(body.servers).toEqual([
      expect.objectContaining({ serverId: "demo", installed: true, state: "never" }),
    ]);
  });

  it("shows a running server, then a clean stop the client asked for", async () => {
    const runId = await launch();
    await call("POST", `/api/runs/${runId}/started`, { pid: 4242, host: "test-host" });
    let [demo] = (await json(await call("GET", "/api/status?server=demo"))).servers;
    expect(demo).toMatchObject({ state: "running", pid: 4242, active: 1 });

    await call("POST", `/api/runs/${runId}/exit`, {
      exitCode: null,
      signal: "SIGTERM",
      stopped: true,
    });
    [demo] = (await json(await call("GET", "/api/status?server=demo"))).servers;
    expect(demo).toMatchObject({ state: "stopped", signal: "SIGTERM", crashes: 0 });
  });

  it("counts a crash", async () => {
    const runId = await launch();
    await call("POST", `/api/runs/${runId}/exit`, { exitCode: 1, signal: null });
    const [demo] = (await json(await call("GET", "/api/status?server=demo"))).servers;
    expect(demo).toMatchObject({ state: "crashed", exitCode: 1, crashes: 1, crashes24h: 1 });
  });

  it("answers 404 for a server outside the catalogue", async () => {
    expect((await call("GET", "/api/status?server=nope")).status).toBe(404);
  });
});
