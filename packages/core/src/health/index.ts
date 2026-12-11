import { hostname } from "node:os";
import type { RunsRepo } from "../store/runs.ts";

export interface ServerHealth {
  serverId: string;
  installed: boolean;
  /**
   * running: at least one run is live. stopped: the last run ended cleanly.
   * crashed: the last run failed. never: installed but not started yet.
   */
  state: "running" | "stopped" | "crashed" | "never";
  /** Live runs: two clients using one server start it twice. */
  active: number;
  pid: number | null;
  lastStartedAt: string | null;
  lastEndedAt: string | null;
  /** How long the newest live run has been up. */
  uptimeMs: number | null;
  /** How long the last finished run lasted. */
  lastRunMs: number | null;
  exitCode: number | null;
  signal: string | null;
  error: string | null;
  runs: number;
  crashes: number;
  crashes24h: number;
  lastStderr: string | null;
}

export const LOST_RUN_ERROR =
  "the launcher stopped without reporting an exit (it may have been killed)";

/** A run with no process id after this long never really started. */
const START_GRACE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** True when a process with this id exists. EPERM means it exists but is not ours. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
}

export interface HealthOptions {
  now?: Date;
  isAlive?: (pid: number) => boolean;
  /** This machine's name: process ids are only checked for runs launched here. */
  host?: string;
}

export interface ServerHealthOptions extends HealthOptions {
  /** Report on this one server only, whether or not it is installed or has run. */
  only?: string;
}

/**
 * Marks runs whose launcher is gone as failed. A launcher killed outright
 * (kill -9, a crashed client) cannot report its exit, so without this its run
 * would show as running for ever. Runs from another machine, such as a
 * launcher on the host talking to mcpOS in Docker, are left alone.
 */
export function reconcileRuns(runs: RunsRepo, options: HealthOptions = {}): number {
  const now = (options.now ?? new Date()).getTime();
  const isAlive = options.isAlive ?? processAlive;
  const host = options.host ?? hostname();
  let lost = 0;
  for (const run of runs.open()) {
    if (run.host !== null && run.host !== host) continue;
    const gone =
      run.pid === null
        ? now - Date.parse(run.startedAt) > START_GRACE_MS
        : run.host !== null && !isAlive(run.pid);
    if (gone) {
      runs.finished(run.id, { error: LOST_RUN_ERROR });
      lost++;
    }
  }
  return lost;
}

/** Health for every installed server and every server that has run. */
export function serverHealth(
  runs: RunsRepo,
  installed: readonly string[],
  options: ServerHealthOptions = {},
): ServerHealth[] {
  reconcileRuns(runs, options);
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const summaries = new Map(runs.summaries(since).map((s) => [s.serverId, s]));
  const live = new Map<string, ReturnType<RunsRepo["open"]>>();
  for (const run of runs.open()) live.set(run.serverId, [...(live.get(run.serverId) ?? []), run]);

  const ids = options.only
    ? [options.only]
    : [...new Set([...installed, ...summaries.keys()])].sort();
  return ids.map((serverId) => {
    const summary = summaries.get(serverId);
    const latest = runs.latest(serverId);
    const active = live.get(serverId) ?? [];
    const newestLive = active.sort((a, b) => b.id - a.id)[0];
    const state: ServerHealth["state"] = !latest
      ? "never"
      : newestLive
        ? "running"
        : latest.status === "failed"
          ? "crashed"
          : "stopped";
    const finished = latest && !newestLive ? latest : undefined;
    return {
      serverId,
      installed: installed.includes(serverId),
      state,
      active: active.length,
      pid: newestLive?.pid ?? null,
      lastStartedAt: latest?.startedAt ?? null,
      lastEndedAt: finished?.endedAt ?? null,
      uptimeMs: newestLive ? now.getTime() - Date.parse(newestLive.startedAt) : null,
      lastRunMs:
        finished?.endedAt != null
          ? Date.parse(finished.endedAt) - Date.parse(finished.startedAt)
          : null,
      exitCode: finished?.exitCode ?? null,
      signal: finished?.signal ?? null,
      error: finished?.error ?? null,
      runs: Number(summary?.runs ?? 0),
      crashes: Number(summary?.crashes ?? 0),
      crashes24h: Number(summary?.recent ?? 0),
      lastStderr: runs.lastStderr(serverId) ?? null,
    };
  });
}

/** 3s, 4m 10s, 2h 5m, 3d 4h: short enough for a table column. */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
