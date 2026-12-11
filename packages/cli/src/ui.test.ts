import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  memoryKeyProvider,
  type RunningService,
  ServiceClient,
  ServiceUnavailableError,
  startService,
} from "@mcpos/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTestDir } from "../../core/src/testing/remove-dir.ts";
import { type CliDeps, run } from "./main.ts";

let dataDir: string;
let service: RunningService;
let deps: CliDeps;
let opened: string[];

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "mcpos-cli-ui-"));
  service = await startService({ dataDir, port: 0, keyProvider: memoryKeyProvider() });
  opened = [];
  deps = {
    dataDir,
    connect: async () => new ServiceClient(service.url, service.token),
    openUrl: async (url) => {
      opened.push(url);
    },
  };
});

afterEach(async () => {
  await service.stop();
  await removeTestDir(dataDir);
});

const cli = (...argv: string[]) => run(argv, deps);

async function redeem(link: string) {
  const code = new URL(link).hash.replace("#code=", "");
  const res = await fetch(`${service.url}/api/ui/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  return res.status;
}

describe("ui", () => {
  it("opens the UI with a one-time sign-in link", async () => {
    const result = await cli("ui");
    expect(result).toEqual({ code: 0, stdout: `Opened mcpOS at ${service.url}/\n`, stderr: "" });
    expect(opened).toHaveLength(1);
    const link = opened[0] as string;
    expect(link).toMatch(new RegExp(`^${service.url}/#code=[A-Za-z0-9_-]{32}$`));
    expect(link).not.toContain(service.token);
    expect(await redeem(link)).toBe(200);
    expect(await redeem(link)).toBe(401);
  });

  it("prints the link instead with --no-open", async () => {
    const result = await cli("ui", "--no-open");
    expect(opened).toEqual([]);
    const link = result.stdout.trim().split("\n").at(-1) as string;
    expect(result.stdout).toContain("works once");
    expect(await redeem(link)).toBe(200);
  });

  it("prints the link when no browser opens", async () => {
    deps.openUrl = async () => {
      throw new Error("no browser");
    };
    const result = await cli("ui");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Could not open a browser");
  });

  it("needs the service", async () => {
    deps.connect = async () => {
      throw new ServiceUnavailableError();
    };
    const result = await cli("ui");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("mcpOS is not running");
  });

  it("takes no arguments", async () => {
    expect((await cli("ui", "extra")).code).toBe(2);
  });
});
