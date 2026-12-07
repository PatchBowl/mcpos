import { rm } from "node:fs/promises";

/**
 * Removes a test's temporary data directory. On Windows a SQLite file stays
 * locked until its last statement is garbage collected, so collect first and
 * retry while the lock clears.
 */
export async function removeTestDir(dir: string): Promise<void> {
  (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc(true);
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
