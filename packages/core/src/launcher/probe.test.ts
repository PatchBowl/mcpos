import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type CatalogEntry, catalogEntrySchema } from "@mcpos/catalog-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ServiceClient } from "../service/client.ts";
import { type RunningService, startService } from "../service/server.ts";
import { removeTestDir } from "../testing/remove-dir.ts";
import { memoryKeyProvider } from "../vault/index.ts";
import { PROTOCOL_VERSION, probeServer } from "./probe.ts";

const fixture = resolve(import.meta.dirname, "fixtures/mcp-server.ts");

const entry = (id: string, command: string, args: string[]): CatalogEntry =>
  catalogEntrySchema.parse({
    id,
    name: id,
    description: "test server",
    category: "other",
    source: { type: "github", repo: "patchbowl/test", version: "v1" },
    runtime: { command, args },
    license: "MIT",
    secrets: [{ key: "DEMO_TOKEN", description: "t", type: "token" }],
    settings: [{ key: "DEMO_MODE", description: "fixture behaviour", default: "ok" }],
  });

let dataDir: string;
let service: RunningService;
let client: ServiceClient;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "mcpos-probe-"));
  service = await startService({
    dataDir,
    port: 0,
    keyProvider: memoryKeyProvider(),
    entries: [
      entry("fixture", process.execPath, [fixture]),
      entry("missing-runtime", "mcpos-test-no-such-command", []),
    ],
  });
  client = new ServiceClient(service.url, service.token);
  await client.setSecret("fixture", "DEMO_TOKEN", "probe-secret-value-42");
});

afterEach(async () => {
  await service.stop();
  await removeTestDir(dataDir);
});

const probe = (timeoutMs = 10_000) => probeServer({ client, serverId: "fixture", timeoutMs });
const mode = (value: string) => client.setSetting("fixture", "DEMO_MODE", value);

describe("probeServer", () => {
  it("runs the handshake and lists every tool across pages", async () => {
    const result = await probe();
    expect(result).toMatchObject({
      ok: true,
      error: null,
      server: { name: "fixture-server", version: "1.2.3" },
      protocolVersion: PROTOCOL_VERSION,
    });
    expect(result.tools.map((t) => t.name)).toEqual(["get_time", "convert_time", "no_description"]);
    expect(result.timings.initializeMs).toBeGreaterThanOrEqual(0);
    expect(result.timings.toolsMs).toBeGreaterThanOrEqual(result.timings.initializeMs ?? 0);
  });

  it("records the run as a clean stop with redacted stderr", async () => {
    const result = await probe();
    const { runs } = await client.runs("fixture");
    expect(runs[0]).toMatchObject({ id: result.runId, status: "exited", error: null });
    const { logs } = await client.logs({ serverId: "fixture" });
    const text = logs.map((l) => l.line).join("\n");
    expect(text).toContain("token [redacted]");
    expect(text).not.toContain("probe-secret-value-42");
    expect(text).toContain("test: 3 tool(s) listed");
    expect(result.stderr.join("\n")).not.toContain("probe-secret-value-42");
  });

  it("copes with a server that declares no tools", async () => {
    await mode("notools");
    const result = await probe();
    expect(result.ok).toBe(true);
    expect(result.tools).toEqual([]);
  });

  it("skips stdout lines that are not JSON-RPC", async () => {
    await mode("noisy");
    expect((await probe()).ok).toBe(true);
  });

  it("reports a server that exits during the handshake, with its stderr", async () => {
    await mode("crash");
    const result = await probe();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/exited \(code 2\) before the handshake finished/);
    expect(result.stderr).toContain("fatal: cannot reach upstream API");
    const { runs } = await client.runs("fixture");
    expect(runs[0]).toMatchObject({ status: "failed", exitCode: 2 });
  });

  it("reports a JSON-RPC error answer", async () => {
    await mode("error");
    const result = await probe();
    expect(result.error).toBe("initialize failed: upstream refused the token");
  });

  it("gives up on a server that never answers, and stops it", async () => {
    await mode("silent");
    const result = await probe(500);
    expect(result.ok).toBe(false);
    expect(result.error).toBe("no answer to initialize within 1s");
    const { runs } = await client.runs("fixture");
    expect(runs[0]?.status).toBe("failed");
    expect(runs[0]?.endedAt).not.toBeNull();
  });

  it("explains a missing secret without starting anything", async () => {
    await client.deleteSecret("fixture", "DEMO_TOKEN");
    const result = await probe();
    expect(result.ok).toBe(false);
    expect(result.error).toContain("mcpos secrets set fixture DEMO_TOKEN");
    expect(result.runId).toBeNull();
  });

  it("explains a missing runtime", async () => {
    await client.setSecret("missing-runtime", "DEMO_TOKEN", "x-value-1");
    const result = await probeServer({ client, serverId: "missing-runtime" });
    expect(result.error).toMatch(/could not find "mcpos-test-no-such-command"/);
  });
});
