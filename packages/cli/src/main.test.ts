import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledCatalog, VERSION } from "@mcpos/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HELP, run } from "./main.ts";

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "mcpos-cli-"));
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

const cli = (...argv: string[]) => run(argv, { dataDir });

describe("help and version", () => {
  it("prints help with no arguments", async () => {
    expect(await cli()).toEqual({ code: 0, stdout: HELP, stderr: "" });
  });

  it.each(["help", "-h", "--help"])("prints help for %s", async (flag) => {
    expect((await cli(flag)).stdout).toBe(HELP);
  });

  it.each(["version", "-v", "--version"])("prints the version for %s", async (flag) => {
    expect(await cli(flag)).toEqual({ code: 0, stdout: `${VERSION}\n`, stderr: "" });
  });

  it("fails with exit code 2 on an unknown command", async () => {
    const result = await cli("frobnicate");
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('unknown command "frobnicate"');
  });
});

describe("catalog", () => {
  it("lists every bundled server", async () => {
    const result = await cli("catalog", "list");
    expect(result.code).toBe(0);
    for (const entry of bundledCatalog().entries) expect(result.stdout).toContain(entry.id);
  });

  it("filters by category", async () => {
    const result = await cli("catalog", "list", "--category", "web");
    const ids = JSON.parse((await cli("catalog", "list", "--category=web", "--json")).stdout).map(
      (e: { id: string }) => e.id,
    );
    expect(ids).toContain("fetch");
    expect(ids).not.toContain("git");
    expect(result.stdout).toContain("fetch");
  });

  it("rejects an unknown category", async () => {
    const result = await cli("catalog", "list", "--category", "games");
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("unknown category");
  });

  it("shows one server without any secret values", async () => {
    const result = await cli("catalog", "show", "github");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("ghcr.io/github/github-mcp-server");
    expect(result.stdout).toContain("GITHUB_PERSONAL_ACCESS_TOKEN (token, required)");
  });

  it("explains a missing server", async () => {
    const result = await cli("catalog", "show", "nope");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('no server "nope"');
  });

  it("asks for an id", async () => {
    expect((await cli("catalog", "show")).code).toBe(2);
  });

  it("refreshes from a URL and then lists the refreshed catalogue", async () => {
    const one = bundledCatalog().entries.filter((e) => e.id === "time");
    const fetch = async () => new Response(JSON.stringify({ format: 1, entries: one }));
    const refreshed = await run(["catalog", "refresh"], { dataDir, fetch });
    expect(refreshed.code).toBe(0);
    expect(refreshed.stdout).toContain("Catalogue refreshed: 1 server ");
    expect(refreshed.stdout).toContain("removed");

    const listed = await cli("catalog", "list", "--json");
    expect(JSON.parse(listed.stdout).map((e: { id: string }) => e.id)).toEqual(["time"]);
  });

  it("reports a failed refresh and keeps exit code 1", async () => {
    const fetch = async () => new Response("nope", { status: 503 });
    const result = await run(["catalog", "refresh"], { dataDir, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("HTTP 503");
  });

  it("refuses a plain http catalogue URL", async () => {
    const result = await cli("catalog", "refresh", "--url", "http://example.com/c.json");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("https");
  });
});
