import { mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { memoryKeyProvider, type RunningService, ServiceClient, startService } from "@mcpos/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTestDir } from "../../core/src/testing/remove-dir.ts";
import { type CliDeps, run } from "./main.ts";

let dataDir: string;
let service: RunningService;
let deps: CliDeps;
let typed: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "mcpos-cli-svc-"));
  service = await startService({ dataDir, port: 0, keyProvider: memoryKeyProvider() });
  typed = "ghp_from_prompt_1234";
  deps = {
    dataDir,
    connect: async () => new ServiceClient(service.url, service.token),
    readSecret: async () => typed,
  };
});

afterEach(async () => {
  await service.stop();
  await removeTestDir(dataDir);
});

const cli = (...argv: string[]) => run(argv, deps);

describe("secrets", () => {
  it("stores a value read from the prompt and lists it by name only", async () => {
    const set = await cli("secrets", "set", "github", "GITHUB_PERSONAL_ACCESS_TOKEN");
    expect(set).toEqual({
      code: 0,
      stdout: "Stored GITHUB_PERSONAL_ACCESS_TOKEN for github.\n",
      stderr: "",
    });
    const list = await cli("secrets", "list", "github");
    expect(list.stdout).toMatch(/GITHUB_PERSONAL_ACCESS_TOKEN\s+token\s+yes\s+yes/);
    expect(list.stdout).not.toContain(typed);
  });

  it("never takes a value as an argument", async () => {
    const result = await cli("secrets", "set", "github", "GITHUB_PERSONAL_ACCESS_TOKEN", "ghp_x");
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("never taken as arguments");
    expect((await cli("secrets", "list", "github")).stdout).toMatch(/yes\s+no\s+-/);
  });

  it("names the secrets a server does use when the key is wrong", async () => {
    const result = await cli("secrets", "set", "github", "GITHUB_TOKEN");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Its secrets: GITHUB_PERSONAL_ACCESS_TOKEN");
  });

  it("stores nothing for an empty value", async () => {
    typed = "";
    const result = await cli("secrets", "set", "github", "GITHUB_PERSONAL_ACCESS_TOKEN");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("nothing was stored");
  });

  it("rotates and deletes", async () => {
    await cli("secrets", "set", "brave-search", "BRAVE_API_KEY");
    typed = "new-value-5678";
    expect((await cli("secrets", "rotate", "brave-search", "BRAVE_API_KEY")).stdout).toBe(
      "Rotated BRAVE_API_KEY for brave-search.\n",
    );
    expect((await cli("secrets", "delete", "brave-search", "BRAVE_API_KEY")).code).toBe(0);
    expect((await cli("secrets", "delete", "brave-search", "BRAVE_API_KEY")).code).toBe(1);
  });

  it("says when a server needs no secrets", async () => {
    expect((await cli("secrets", "list", "time")).stdout).toBe("time needs no secrets.\n");
  });

  it("rotates the master key", async () => {
    await cli("secrets", "set", "github", "GITHUB_PERSONAL_ACCESS_TOKEN");
    expect((await cli("secrets", "rotate-key")).stdout).toBe(
      "Master key rotated; 1 secret(s) re-encrypted.\n",
    );
  });

  it("generates a key for MCPOS_MASTER_KEY", async () => {
    const result = await cli("secrets", "generate-key");
    expect(Buffer.from(result.stdout.trim(), "base64")).toHaveLength(32);
  });
});

describe("settings", () => {
  it("expands ~ in paths and shows the value", async () => {
    expect((await cli("settings", "set", "sqlite", "SQLITE_DB_PATH", "~/data.db")).code).toBe(0);
    const list = await cli("settings", "list", "sqlite");
    expect(list.stdout).toContain(join(homedir(), "data.db"));
  });

  it("takes several values for a path list", async () => {
    await cli("settings", "set", "filesystem", "ALLOWED_DIRECTORIES", "/srv/a", "/srv/b");
    const list = await cli("settings", "list", "filesystem");
    expect(list.stdout).toContain(`${resolve("/srv/a")}, ${resolve("/srv/b")}`);
  });

  it("shows defaults and clears values", async () => {
    expect((await cli("settings", "list", "gitlab")).stdout).toContain(
      "https://gitlab.com/api/v4 (default)",
    );
    await cli("settings", "set", "gitlab", "GITLAB_API_URL", "https://git.example.com/api/v4");
    expect((await cli("settings", "unset", "gitlab", "GITLAB_API_URL")).code).toBe(0);
  });

  it("refuses two values for a single setting", async () => {
    expect((await cli("settings", "set", "sqlite", "SQLITE_DB_PATH", "/a", "/b")).code).toBe(2);
  });
});

describe("run, runs and logs", () => {
  it("explains what is missing instead of starting", async () => {
    const result = await cli("run", "github");
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("mcpos secrets set github GITHUB_PERSONAL_ACCESS_TOKEN");
  });

  it("has nothing to show before any run", async () => {
    expect((await cli("runs")).stdout).toBe("No runs yet.\n");
    expect((await cli("logs", "github")).stdout).toBe("No log lines yet.\n");
  });
});

describe("without the service", () => {
  it("tells the user to start mcpOS", async () => {
    const offline: CliDeps = {
      dataDir,
      connect: async () => new ServiceClient("http://127.0.0.1:9", service.token),
    };
    for (const argv of [["run", "time"], ["secrets", "list", "github"], ["runs"]]) {
      const result = await run(argv, offline);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain('mcpOS is not running. Start it with "mcpos serve"');
    }
  });

  it("finds no token in an empty data directory", async () => {
    const empty = await mkdtemp(join(tmpdir(), "mcpos-empty-"));
    try {
      const result = await run(["secrets", "list", "github"], { dataDir: empty });
      expect(result.stderr).toContain("mcpOS is not running");
    } finally {
      await removeTestDir(empty);
    }
  });
});
