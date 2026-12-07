import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrate, openStore } from "./index.ts";
import { MIGRATIONS } from "./migrations.ts";
import { LOG_LINES_KEPT, MAX_LINE, RunsRepo } from "./runs.ts";
import { SettingsRepo } from "./settings.ts";

describe("openStore", () => {
  it("applies every migration once", () => {
    const store = openStore(":memory:");
    expect(migrate(store.sqlite)).toBe(MIGRATIONS.length);
    expect(store.sqlite.query("PRAGMA user_version").get()).toEqual({
      user_version: MIGRATIONS.length,
    });
  });

  it.skipIf(process.platform === "win32")("creates an owner-only file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcpos-store-"));
    try {
      const file = join(dir, "nested", "mcpos.db");
      openStore(file).close();
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(join(dir, "nested"))).mode & 0o777).toBe(0o700);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("SettingsRepo", () => {
  it("sets, replaces and clears values per server", () => {
    const settings = new SettingsRepo(openStore(":memory:"));
    settings.set("sqlite", "DB", "/a.db");
    settings.set("sqlite", "DB", "/b.db");
    settings.set("other", "DB", "/c.db");
    expect([...settings.values("sqlite")]).toEqual([["DB", "/b.db"]]);
    expect(settings.unset("sqlite", "DB")).toBe(true);
    expect(settings.unset("sqlite", "DB")).toBe(false);
    expect(settings.list("other")).toHaveLength(1);
  });
});

describe("RunsRepo", () => {
  it("records a run from start to exit", () => {
    const runs = new RunsRepo(openStore(":memory:"));
    const run = runs.create("git", "uvx mcp-server-git@1");
    expect(run.status).toBe("starting");
    runs.started(run.id, 4242);
    expect(runs.get(run.id)).toMatchObject({ status: "running", pid: 4242 });
    runs.finished(run.id, { exitCode: 0 });
    expect(runs.get(run.id)).toMatchObject({ status: "exited", exitCode: 0 });
    const crashed = runs.create("git", "x");
    runs.finished(crashed.id, { exitCode: 3 });
    expect(runs.get(crashed.id)?.status).toBe("failed");
    expect(runs.list({ serverId: "git" }).map((r) => r.id)).toEqual([crashed.id, run.id]);
  });

  it(`keeps the newest ${LOG_LINES_KEPT} lines per server`, () => {
    const runs = new RunsRepo(openStore(":memory:"));
    const run = runs.create("git", "x");
    const other = runs.create("time", "y");
    runs.appendLogs(other.id, [{ stream: "stderr", line: "keep me" }]);
    for (let batch = 0; batch < 3; batch++) {
      runs.appendLogs(
        run.id,
        Array.from({ length: 500 }, (_, i) => ({
          stream: "stderr" as const,
          line: `l${batch * 500 + i}`,
        })),
      );
    }
    const lines = runs.logs({ serverId: "git", limit: 5000 });
    expect(lines).toHaveLength(LOG_LINES_KEPT);
    expect(lines[0]?.line).toBe("l500");
    expect(lines.at(-1)?.line).toBe("l1499");
    expect(runs.logs({ serverId: "time" }).map((l) => l.line)).toEqual(["keep me"]);
  });

  it("cuts very long lines", () => {
    const runs = new RunsRepo(openStore(":memory:"));
    const run = runs.create("git", "x");
    runs.appendLogs(run.id, [{ stream: "stderr", line: "x".repeat(MAX_LINE + 50) }]);
    expect(runs.logs({ runId: run.id })[0]?.line).toHaveLength(MAX_LINE + 3);
  });
});
