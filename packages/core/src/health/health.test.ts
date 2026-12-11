import { describe, expect, it } from "vitest";
import { openStore } from "../store/index.ts";
import { RunsRepo } from "../store/runs.ts";
import {
  formatDuration,
  LOST_RUN_ERROR,
  processAlive,
  reconcileRuns,
  serverHealth,
} from "./index.ts";

const HOST = "this-host";
const alive = (pids: number[]) => ({ host: HOST, isAlive: (pid: number) => pids.includes(pid) });

function repo() {
  return new RunsRepo(openStore(":memory:"));
}

describe("RunsRepo.finished", () => {
  it("counts non-zero exits, signals and errors as crashes", () => {
    const runs = repo();
    for (const result of [{ exitCode: 1 }, { signal: "SIGKILL" }, { error: "boom" }]) {
      const run = runs.create("s", "x");
      runs.finished(run.id, result);
      expect(runs.get(run.id)?.status).toBe("failed");
    }
  });

  it("does not count a stop the client asked for", () => {
    const runs = repo();
    const run = runs.create("s", "x");
    runs.finished(run.id, { exitCode: null, signal: "SIGTERM", stopped: true });
    expect(runs.get(run.id)?.status).toBe("exited");
  });
});

describe("reconcileRuns", () => {
  it("marks a run whose launcher is gone as failed", () => {
    const runs = repo();
    const dead = runs.create("s", "x");
    runs.started(dead.id, 111, HOST);
    const live = runs.create("s", "x");
    runs.started(live.id, 222, HOST);
    expect(reconcileRuns(runs, alive([222]))).toBe(1);
    expect(runs.get(dead.id)).toMatchObject({ status: "failed", error: LOST_RUN_ERROR });
    expect(runs.get(live.id)?.status).toBe("running");
  });

  it("leaves runs from another machine alone", () => {
    const runs = repo();
    const run = runs.create("s", "x");
    runs.started(run.id, 111, "docker-host");
    expect(reconcileRuns(runs, alive([]))).toBe(0);
  });

  it("gives up on a run that never reported a process after a minute", () => {
    const runs = repo();
    const run = runs.create("s", "x");
    const later = new Date(Date.parse(run.startedAt) + 61_000);
    expect(
      reconcileRuns(runs, { ...alive([]), now: new Date(Date.parse(run.startedAt) + 1000) }),
    ).toBe(0);
    expect(reconcileRuns(runs, { ...alive([]), now: later })).toBe(1);
  });
});

describe("serverHealth", () => {
  it("reports installed servers that never ran", () => {
    expect(serverHealth(repo(), ["git"], alive([]))).toEqual([
      expect.objectContaining({ serverId: "git", installed: true, state: "never", runs: 0 }),
    ]);
  });

  it("reports a running server with uptime and live runs", () => {
    const runs = repo();
    const a = runs.create("git", "x");
    runs.started(a.id, 10, HOST);
    const b = runs.create("git", "x");
    runs.started(b.id, 11, HOST);
    const now = new Date(Date.parse(b.startedAt) + 5000);
    const [h] = serverHealth(runs, ["git"], { ...alive([10, 11]), now });
    expect(h).toMatchObject({
      state: "running",
      active: 2,
      pid: 11,
      uptimeMs: 5000,
      exitCode: null,
    });
  });

  it("reports a crash with its reason and counts", () => {
    const runs = repo();
    const ok = runs.create("time", "x");
    runs.finished(ok.id, { exitCode: 0 });
    const bad = runs.create("time", "x");
    runs.appendLogs(bad.id, [{ stream: "stderr", line: "fatal: no token" }]);
    runs.finished(bad.id, { exitCode: 2 });
    const [h] = serverHealth(runs, [], alive([]));
    expect(h).toMatchObject({
      serverId: "time",
      installed: false,
      state: "crashed",
      exitCode: 2,
      runs: 2,
      crashes: 1,
      crashes24h: 1,
      lastStderr: "fatal: no token",
    });
    expect(h?.lastRunMs).toBeGreaterThanOrEqual(0);
  });

  it("counts only the last day's crashes as recent", () => {
    const runs = repo();
    const run = runs.create("time", "x");
    runs.finished(run.id, { exitCode: 1 });
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const [h] = serverHealth(runs, [], { ...alive([]), now: nextWeek });
    expect(h).toMatchObject({ crashes: 1, crashes24h: 0 });
  });

  it("reports a single server on request, installed or not", () => {
    const runs = repo();
    runs.create("other", "x");
    const list = serverHealth(runs, ["git"], { ...alive([]), only: "fetch" });
    expect(list.map((h) => [h.serverId, h.state, h.installed])).toEqual([
      ["fetch", "never", false],
    ]);
  });
});

describe("helpers", () => {
  it("formats durations for a table", () => {
    expect(formatDuration(3_400)).toBe("3s");
    expect(formatDuration(250_000)).toBe("4m 10s");
    expect(formatDuration(2 * 3600_000 + 5 * 60_000)).toBe("2h 5m");
    expect(formatDuration(76 * 3600_000)).toBe("3d 4h");
  });

  it("knows this process is alive", () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(2 ** 22 + 12345)).toBe(false);
  });
});
