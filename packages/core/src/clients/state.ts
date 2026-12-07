import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Store } from "../store/index.ts";
import { clientBackups, clients, installed } from "../store/schema.ts";

/** The servers mcpOS writes into every enabled client. */
export class InstalledRepo {
  constructor(private readonly store: Store) {}

  list(): string[] {
    return this.store.db
      .select({ serverId: installed.serverId })
      .from(installed)
      .orderBy(asc(installed.serverId))
      .all()
      .map((row) => row.serverId);
  }

  add(serverIds: readonly string[]): void {
    const installedAt = new Date().toISOString();
    for (const serverId of serverIds) {
      this.store.db.insert(installed).values({ serverId, installedAt }).onConflictDoNothing().run();
    }
  }

  remove(serverIds: readonly string[]): void {
    if (serverIds.length === 0) return;
    this.store.db
      .delete(installed)
      .where(inArray(installed.serverId, [...serverIds]))
      .run();
  }
}

export interface ClientChoice {
  enabled: boolean;
  /** A config file the user picked, used in place of the detected one. */
  configPath: string | null;
}

/** What the user chose per client. A client with no row follows detection. */
export class ClientChoicesRepo {
  constructor(private readonly store: Store) {}

  get(clientId: string): ClientChoice | undefined {
    return this.store.db
      .select({ enabled: clients.enabled, configPath: clients.configPath })
      .from(clients)
      .where(eq(clients.clientId, clientId))
      .get();
  }

  set(clientId: string, choice: ClientChoice): void {
    const updatedAt = new Date().toISOString();
    this.store.db
      .insert(clients)
      .values({ clientId, ...choice, updatedAt })
      .onConflictDoUpdate({ target: clients.clientId, set: { ...choice, updatedAt } })
      .run();
  }
}

export interface Backup {
  id: number;
  clientId: string;
  configPath: string;
  /** False when the config did not exist before mcpOS wrote it. */
  existed: boolean;
  /** "sync" for a backup taken before a sync, "restore" for one taken before a restore. */
  reason: "sync" | "restore";
  /** Backups taken by one command share a batch, so `mcpos restore` can undo it whole. */
  batch: string;
  createdAt: string;
}

/** Backups kept per client; older ones are removed. */
export const BACKUPS_KEPT = 20;

/**
 * Copies of client config files, taken before every write. The text sits in
 * files under the data directory (owner-only); the database keeps the index.
 */
export class BackupsRepo {
  constructor(
    private readonly store: Store,
    private readonly dir: string,
  ) {}

  static newBatch(): string {
    return `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  }

  private columns = {
    id: clientBackups.id,
    clientId: clientBackups.clientId,
    configPath: clientBackups.configPath,
    existed: clientBackups.existed,
    reason: clientBackups.reason,
    batch: clientBackups.batch,
    createdAt: clientBackups.createdAt,
  };

  create(input: {
    clientId: string;
    configPath: string;
    content: string | null;
    reason: Backup["reason"];
    batch: string;
  }): Backup {
    const createdAt = new Date().toISOString();
    let backupFile: string | null = null;
    if (input.content !== null) {
      const folder = join(this.dir, input.clientId);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const stamp = createdAt.replaceAll(":", "").replaceAll("-", "").replace(".", "");
      backupFile = join(folder, `${stamp}-${randomBytes(3).toString("hex")}.bak`);
      writeFileSync(backupFile, input.content, { mode: 0o600 });
      if (process.platform !== "win32") chmodSync(backupFile, 0o600);
    }
    const row = this.store.db
      .insert(clientBackups)
      .values({
        clientId: input.clientId,
        configPath: input.configPath,
        backupFile,
        existed: input.content !== null,
        reason: input.reason,
        batch: input.batch,
        createdAt,
      })
      .returning(this.columns)
      .get();
    this.prune(input.clientId);
    return row;
  }

  get(id: number): Backup | undefined {
    return this.store.db
      .select(this.columns)
      .from(clientBackups)
      .where(eq(clientBackups.id, id))
      .get();
  }

  list(clientId?: string): Backup[] {
    return this.store.db
      .select(this.columns)
      .from(clientBackups)
      .where(clientId ? eq(clientBackups.clientId, clientId) : undefined)
      .orderBy(desc(clientBackups.id))
      .all();
  }

  /** The newest backup taken before a sync, for one client or across all. */
  latestSync(clientId?: string): Backup | undefined {
    return this.store.db
      .select(this.columns)
      .from(clientBackups)
      .where(
        clientId
          ? and(eq(clientBackups.reason, "sync"), eq(clientBackups.clientId, clientId))
          : eq(clientBackups.reason, "sync"),
      )
      .orderBy(desc(clientBackups.id))
      .limit(1)
      .get();
  }

  inBatch(batch: string): Backup[] {
    return this.store.db
      .select(this.columns)
      .from(clientBackups)
      .where(eq(clientBackups.batch, batch))
      .orderBy(asc(clientBackups.id))
      .all();
  }

  /** The text the backup holds, or null when the file did not exist then. */
  content(id: number): string | null {
    const row = this.store.db
      .select({ backupFile: clientBackups.backupFile })
      .from(clientBackups)
      .where(eq(clientBackups.id, id))
      .get();
    if (!row) throw new Error(`no backup ${id}`);
    return row.backupFile === null ? null : readFileSync(row.backupFile, "utf8");
  }

  private prune(clientId: string): void {
    const old = this.store.db
      .select({ id: clientBackups.id, backupFile: clientBackups.backupFile })
      .from(clientBackups)
      .where(eq(clientBackups.clientId, clientId))
      .orderBy(desc(clientBackups.id))
      .all()
      .slice(BACKUPS_KEPT);
    for (const row of old) {
      if (row.backupFile) rmSync(row.backupFile, { force: true });
      this.store.db.delete(clientBackups).where(eq(clientBackups.id, row.id)).run();
    }
  }
}
