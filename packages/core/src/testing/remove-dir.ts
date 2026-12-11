import { rm } from "node:fs/promises";

const gc = () => (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc(true);

/**
 * Removes a test's temporary data directory. On Windows a SQLite file stays
 * locked until its last statement is garbage collected, so collect and retry
 * while the lock clears. If Windows still holds it after that, the folder is
 * left in the temp directory rather than failing a test that passed.
 */
export async function removeTestDir(dir: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    gc();
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const locked = code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY";
      if (!locked) throw error;
      if (attempt >= 20) {
        if (process.platform === "win32") return;
        throw error;
      }
      await new Promise((done) => setTimeout(done, 100 * Math.min(attempt, 5)));
    }
  }
}
