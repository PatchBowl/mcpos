import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite";
import { MIGRATIONS } from "./migrations.ts";
import * as schema from "./schema.ts";

export type Db = BunSQLiteDatabase<typeof schema>;

export interface Store {
  db: Db;
  sqlite: Database;
  close(): void;
}

export const DB_FILE = "mcpos.db";

/** Applies any migrations newer than the database's user_version. */
export function migrate(sqlite: Database): number {
  const statement = sqlite.prepare("PRAGMA user_version");
  const row = statement.get() as { user_version: number };
  statement.finalize();
  let version = row.user_version;
  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version] as string;
    sqlite.transaction(() => {
      sqlite.exec(sql);
      sqlite.exec(`PRAGMA user_version = ${version + 1}`);
    })();
    version++;
  }
  return version;
}

/**
 * Opens (and creates, if needed) the state database. `:memory:` is for tests.
 * The file is readable by its owner only: it holds ciphertext, run history and
 * logs, never a plaintext secret, but there is no reason for others to read it.
 */
export function openStore(path: string): Store {
  const onDisk = path !== ":memory:";
  if (onDisk) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const sqlite = new Database(path, { create: true, strict: true });
  if (onDisk && process.platform !== "win32") chmodSync(path, 0o600);
  sqlite.exec("PRAGMA journal_mode = WAL");
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec("PRAGMA busy_timeout = 5000");
  migrate(sqlite);
  const db = drizzle({ client: sqlite, schema });
  return {
    db,
    sqlite,
    close: () => {
      // Fold the WAL back into the main file so nothing is left mapped, which
      // matters on Windows where an open file cannot be removed.
      if (onDisk) sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      sqlite.close(false);
    },
  };
}

export { schema };
