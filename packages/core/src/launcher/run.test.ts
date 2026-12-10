import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type CatalogEntry, catalogEntrySchema } from "@mcpos/catalog-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ServiceClient, ServiceUnavailableError } from "../service/client.ts";
import { type RunningService, startService } from "../service/server.ts";
import { removeTestDir } from "../testing/remove-dir.ts";
import { memoryKeyProvider } from "../vault/index.ts";
import { LaunchRefused, runServer } from "./run.ts";

const fixture = resolve(import.meta.dirname, "fixtures/echo-server.ts");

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
    settings: [
      { key: "DEMO_REGION", description: "r", default: "eu" },
      { key: "DEMO_EXIT", description: "exit code" },
    ],
  });

let dataDir: string;
let service: RunningService;
let client: ServiceClient;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "mcpos-run-"));
  service = await startService({
    dataDir,
    port: 0,
    keyProvider: memoryKeyProvider(),
    entries: [
      entry("echo", process.execPath, [fixture]),
      entry("missing-runtime", "mcpos-test-no-such-command", []),
    ],
  });
  client = new ServiceClient(service.url, service.token);
});

afterEach(async () => {
  await service.stop();
  await removeTestDir(dataDir);
});

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

describe("runServer", () => {
  it("starts the server with its secrets, pipes stdio and reports the run", async () => {
    await client.setSecret("echo", "DEMO_TOKEN", "tok-very-secret-123");
    await client.setSetting("echo", "DEMO_EXIT", "3");

    const stderr: string[] = [];
    let stdout: Promise<string> = Promise.resolve("");
    const code = await runServer({
      serverId: "echo",
      client,
      env: { ...process.env, MCPOS_MASTER_KEY: "should-not-leak" },
      stdin: "pipe",
      stdout: "pipe",
      flushMs: 20,
      writeStderr: (text) => stderr.push(text),
      onSpawn: (child) => {
        const sink = child.stdin as { write(s: string): void; end(): void };
        sink.write("hello\n");
        sink.write("quit\n");
        sink.end();
        stdout = readAll(child.stdout as ReadableStream<Uint8Array>);
      },
    });

    expect(code).toBe(3);
    expect(await stdout).toBe("echo:hello\n");
    const err = stderr.join("");
    expect(err).toContain("starting with token [redacted]");
    expect(err).not.toContain("tok-very-secret-123");
    expect(err).toContain("master key visible: no");
    expect(err).toContain("region eu");

    const { runs } = await client.runs("echo");
    expect(runs[0]).toMatchObject({ serverId: "echo", status: "failed", exitCode: 3 });
    expect(runs[0]?.pid).toBeGreaterThan(0);

    const { logs } = await client.logs({ serverId: "echo" });
    const lines = logs.map((l) => l.line);
    expect(lines[0]).toMatch(/^started echo \(pid \d+\)$/);
    expect(lines).toContain("starting with token [redacted]");
    expect(lines.at(-1)).toBe("exited with code 3");
    expect(JSON.stringify(logs)).not.toContain("tok-very-secret-123");
  });

  it("refuses to start while a required secret is missing", async () => {
    await expect(runServer({ serverId: "echo", client })).rejects.toThrow(LaunchRefused);
    await expect(runServer({ serverId: "echo", client })).rejects.toThrow(
      /mcpos secrets set echo DEMO_TOKEN/,
    );
    expect((await client.runs("echo")).runs).toHaveLength(0);
  });

  it("reports a runtime that is not installed", async () => {
    await client.setSecret("missing-runtime", "DEMO_TOKEN", "x-token");
    await expect(runServer({ serverId: "missing-runtime", client })).rejects.toThrow(
      /could not find "mcpos-test-no-such-command"/,
    );
    const { runs } = await client.runs("missing-runtime");
    expect(runs[0]).toMatchObject({ status: "failed" });
    expect(runs[0]?.error).toContain("could not find");
  });

  it("does not count a stop the client asked for as a crash", async () => {
    await client.setSecret("echo", "DEMO_TOKEN", "tok-very-secret-123");
    await runServer({
      serverId: "echo",
      client,
      stdin: "pipe",
      stdout: "pipe",
      flushMs: 20,
      writeStderr: () => {},
      // The client quitting: the launcher gets SIGTERM and passes it on.
      onSpawn: () => setTimeout(() => process.emit("SIGTERM"), 100),
    });
    const { runs } = await client.runs("echo");
    expect(runs[0]).toMatchObject({ status: "exited", error: null });
  });

  it("fails closed when mcpOS is not running", async () => {
    const offline = new ServiceClient("http://127.0.0.1:9", service.token);
    await expect(runServer({ serverId: "echo", client: offline })).rejects.toThrow(
      ServiceUnavailableError,
    );
  });
});
