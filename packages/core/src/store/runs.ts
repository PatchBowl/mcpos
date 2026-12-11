import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { Store } from "./index.ts";
import { runLogs, runs } from "./schema.ts";

/** How many log lines mcpOS keeps per server. Older lines are dropped. */
export const LOG_LINES_KEPT = 1000;
/** Longest line kept, in characters. */
export const MAX_LINE = 4000;

export type Run = typeof runs.$inferSelect;
export type RunLog = typeof runLogs.$inferSelect;

export interface LogLine {
  stream: "stderr" | "event";
  line: string;
  at?: string;
}

/** Start, exit and stderr of every server mcpOS launched. */
export class RunsRepo {
  constructor(private readonly store: Store) {}

  create(serverId: string, command: string): Run {
    return this.store.db
      .insert(runs)
      .values({ serverId, command, status: "starting", startedAt: new Date().toISOString() })
      .returning()
      .get();
  }

  get(id: number): Run | undefined {
    return this.store.db.select().from(runs).where(eq(runs.id, id)).get();
  }

  started(id: number, pid: number, host?: string | null): void {
    this.store.db
      .update(runs)
      .set({ status: "running", pid, host: host ?? null })
      .where(eq(runs.id, id))
      .run();
  }

  /**
   * Records how a run ended. It counts as a crash (status "failed") when it
   * errored, exited non-zero or died of a signal, unless `stopped` says the
   * client or mcpOS stopped it on purpose.
   */
  finished(
    id: number,
    result: {
      exitCode?: number | null;
      signal?: string | null;
      error?: string | null;
      stopped?: boolean;
    },
  ): void {
    const failed =
      Boolean(result.error) ||
      (!result.stopped && ((result.exitCode ?? 0) !== 0 || Boolean(result.signal)));
    this.store.db
      .update(runs)
      .set({
        status: failed ? "failed" : "exited",
        endedAt: new Date().toISOString(),
        exitCode: result.exitCode ?? null,
        signal: result.signal ?? null,
        error: result.error ?? null,
      })
      .where(eq(runs.id, id))
      .run();
  }

  appendLogs(id: number, lines: readonly LogLine[]): void {
    const run = this.get(id);
    if (!run || lines.length === 0) return;
    const now = new Date().toISOString();
    this.store.db
      .insert(runLogs)
      .values(
        lines.map((l) => ({
          runId: id,
          serverId: run.serverId,
          at: l.at ?? now,
          stream: l.stream,
          line: l.line.length > MAX_LINE ? `${l.line.slice(0, MAX_LINE)}...` : l.line,
        })),
      )
      .run();
    this.trim(run.serverId);
  }

  /** Keeps the newest LOG_LINES_KEPT lines for a server. */
  private trim(serverId: string): void {
    const cutoff = this.store.db
      .select({ id: runLogs.id })
      .from(runLogs)
      .where(eq(runLogs.serverId, serverId))
      .orderBy(desc(runLogs.id))
      .limit(1)
      .offset(LOG_LINES_KEPT)
      .get();
    if (cutoff) {
      this.store.db
        .delete(runLogs)
        .where(and(eq(runLogs.serverId, serverId), lt(runLogs.id, cutoff.id + 1)))
        .run();
    }
  }

  /** Runs still marked starting or running. */
  open(): Run[] {
    return this.store.db
      .select()
      .from(runs)
      .where(inArray(runs.status, ["starting", "running"]))
      .all();
  }

  /** Per server: how many runs, how many crashed, and how many crashed since a time. */
  summaries(since: string): { serverId: string; runs: number; crashes: number; recent: number }[] {
    return this.store.db
      .select({
        serverId: runs.serverId,
        runs: sql<number>`count(*)`,
        crashes: sql<number>`coalesce(sum(case when ${runs.status} = 'failed' then 1 else 0 end), 0)`,
        recent: sql<number>`coalesce(sum(case when ${runs.status} = 'failed' and ${runs.startedAt} >= ${since} then 1 else 0 end), 0)`,
      })
      .from(runs)
      .groupBy(runs.serverId)
      .all();
  }

  latest(serverId: string): Run | undefined {
    return this.store.db
      .select()
      .from(runs)
      .where(eq(runs.serverId, serverId))
      .orderBy(desc(runs.id))
      .limit(1)
      .get();
  }

  /** The newest stderr line a server wrote, for a one-line reason next to a crash. */
  lastStderr(serverId: string): string | undefined {
    return this.store.db
      .select({ line: runLogs.line })
      .from(runLogs)
      .where(and(eq(runLogs.serverId, serverId), eq(runLogs.stream, "stderr")))
      .orderBy(desc(runLogs.id))
      .limit(1)
      .get()?.line;
  }

  list(options: { serverId?: string; limit?: number } = {}): Run[] {
    const query = this.store.db.select().from(runs);
    const filtered = options.serverId ? query.where(eq(runs.serverId, options.serverId)) : query;
    return filtered
      .orderBy(desc(runs.id))
      .limit(options.limit ?? 20)
      .all();
  }

  logs(options: { serverId?: string; runId?: number; limit?: number }): RunLog[] {
    const conditions = [
      options.serverId ? eq(runLogs.serverId, options.serverId) : undefined,
      options.runId !== undefined ? eq(runLogs.runId, options.runId) : undefined,
    ].filter((c) => c !== undefined);
    const rows = this.store.db
      .select()
      .from(runLogs)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(runLogs.id))
      .limit(options.limit ?? 200)
      .all();
    return rows.reverse();
  }
}
