import { and, asc, eq } from "drizzle-orm";
import type { Store } from "../store/index.ts";
import { meta, secrets } from "../store/schema.ts";
import { generateRawKey, importKey, open, type Sealed, seal } from "./crypto.ts";
import type { KeyProvider } from "./keys.ts";

export * from "./crypto.ts";
export * from "./keys.ts";

const CHECK_KEY = "vault_check";
const CHECK_AAD = "meta:vault-check";
const CHECK_TEXT = "mcpOS vault";

const slot = (serverId: string, key: string) => `secret:${serverId}:${key}`;
const timestamp = () => new Date().toISOString();

/** What the vault says about a secret. Never the value. */
export interface SecretInfo {
  serverId: string;
  key: string;
  createdAt: string;
  updatedAt: string;
  rotatedAt: string | null;
}

export class VaultKeyError extends Error {}

/**
 * Encrypted secret storage. Values go in through `set` and come out only
 * through `reveal`, which the launch route uses to start a server. Nothing
 * here logs or formats a value.
 */
export class Vault {
  /** Serialises writes, reads and key rotation so none sees a half-rotated vault. */
  private queue: Promise<unknown> = Promise.resolve();

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private constructor(
    private readonly store: Store,
    private readonly provider: KeyProvider,
    private key: CryptoKey,
  ) {}

  /**
   * Opens the vault, creating its master key on first use. Fails closed when
   * a vault already holds secrets but its key is missing or different, rather
   * than making a new key that would orphan them.
   */
  static async open(store: Store, provider: KeyProvider): Promise<Vault> {
    const check = store.db.select().from(meta).where(eq(meta.key, CHECK_KEY)).get();
    let raw = await provider.load();

    if (!raw) {
      if (check) {
        throw new VaultKeyError(
          provider.kind === "keychain"
            ? "this vault's master key is missing from the OS keychain, so its secrets cannot be read. Restore the key, or set MCPOS_MASTER_KEY to it."
            : "this vault's master key is missing, so its secrets cannot be read.",
        );
      }
      raw = generateRawKey();
      await provider.store(raw);
    }

    const key = await importKey(raw);
    if (check) {
      const sealed = unpack(check.value);
      try {
        await open(key, sealed, CHECK_AAD);
      } catch {
        throw new VaultKeyError(
          provider.kind === "env"
            ? "MCPOS_MASTER_KEY does not match the key this vault was created with."
            : "the master key does not match the key this vault was created with.",
        );
      }
    } else {
      const sealed = await seal(key, CHECK_TEXT, CHECK_AAD);
      store.db
        .insert(meta)
        .values({ key: CHECK_KEY, value: pack(sealed) })
        .run();
    }
    return new Vault(store, provider, key);
  }

  get keySource(): KeyProvider["kind"] {
    return this.provider.kind;
  }

  list(serverId: string): SecretInfo[] {
    return this.store.db
      .select({
        serverId: secrets.serverId,
        key: secrets.key,
        createdAt: secrets.createdAt,
        updatedAt: secrets.updatedAt,
        rotatedAt: secrets.rotatedAt,
      })
      .from(secrets)
      .where(eq(secrets.serverId, serverId))
      .orderBy(asc(secrets.key))
      .all();
  }

  has(serverId: string, key: string): boolean {
    return this.list(serverId).some((s) => s.key === key);
  }

  /** Stores or replaces a value. `rotate` records that it replaced an older one. */
  async set(
    serverId: string,
    key: string,
    value: string,
    options: { rotate?: boolean } = {},
  ): Promise<"created" | "updated"> {
    return this.exclusive(() => this.setNow(serverId, key, value, options));
  }

  private async setNow(
    serverId: string,
    key: string,
    value: string,
    options: { rotate?: boolean },
  ): Promise<"created" | "updated"> {
    if (value.length === 0) throw new Error("a secret cannot be empty");
    const sealed = await seal(this.key, value, slot(serverId, key));
    const at = timestamp();
    const existing = this.has(serverId, key);
    if (options.rotate && !existing) throw new Error(`${key} is not set for ${serverId}`);
    this.store.db
      .insert(secrets)
      .values({
        serverId,
        key,
        ciphertext: Buffer.from(sealed.ciphertext),
        iv: Buffer.from(sealed.iv),
        createdAt: at,
        updatedAt: at,
        rotatedAt: options.rotate ? at : null,
      })
      .onConflictDoUpdate({
        target: [secrets.serverId, secrets.key],
        set: {
          ciphertext: Buffer.from(sealed.ciphertext),
          iv: Buffer.from(sealed.iv),
          updatedAt: at,
          ...(options.rotate ? { rotatedAt: at } : {}),
        },
      })
      .run();
    return existing ? "updated" : "created";
  }

  delete(serverId: string, key: string): boolean {
    if (!this.has(serverId, key)) return false;
    this.store.db
      .delete(secrets)
      .where(and(eq(secrets.serverId, serverId), eq(secrets.key, key)))
      .run();
    return true;
  }

  /** Decrypts every secret for one server. Only the launch route calls this. */
  reveal(serverId: string): Promise<Map<string, string>> {
    return this.exclusive(() => this.revealNow(serverId));
  }

  private async revealNow(serverId: string): Promise<Map<string, string>> {
    const rows = this.store.db.select().from(secrets).where(eq(secrets.serverId, serverId)).all();
    const values = new Map<string, string>();
    for (const row of rows) {
      values.set(
        row.key,
        await open(this.key, { ciphertext: row.ciphertext, iv: row.iv }, slot(serverId, row.key)),
      );
    }
    return values;
  }

  /**
   * Re-encrypts everything under a new master key. The database change and
   * the keychain write succeed together or not at all.
   */
  rotateMasterKey(): Promise<{ secrets: number }> {
    return this.exclusive(() => this.rotateNow());
  }

  private async rotateNow(): Promise<{ secrets: number }> {
    if (this.provider.kind === "env") {
      throw new Error(
        "rotate-key needs the OS keychain. With MCPOS_MASTER_KEY, export your secrets, start with a new key and set them again.",
      );
    }
    const oldRaw = await this.provider.load();
    if (!oldRaw) throw new VaultKeyError("the current master key is missing");
    const newRaw = generateRawKey();
    const newKey = await importKey(newRaw);

    const rows = this.store.db.select().from(secrets).all();
    const resealed: { serverId: string; key: string; sealed: Sealed }[] = [];
    for (const row of rows) {
      const aad = slot(row.serverId, row.key);
      const plain = await open(this.key, { ciphertext: row.ciphertext, iv: row.iv }, aad);
      resealed.push({
        serverId: row.serverId,
        key: row.key,
        sealed: await seal(newKey, plain, aad),
      });
    }
    const check = await seal(newKey, CHECK_TEXT, CHECK_AAD);

    const { sqlite } = this.store;
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const update = sqlite.prepare(
        "UPDATE secrets SET ciphertext = ?, iv = ? WHERE server_id = ? AND key = ?",
      );
      for (const r of resealed) {
        update.run(Buffer.from(r.sealed.ciphertext), Buffer.from(r.sealed.iv), r.serverId, r.key);
      }
      sqlite.prepare("UPDATE meta SET value = ? WHERE key = ?").run(pack(check), CHECK_KEY);
      await this.provider.store(newRaw);
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
    try {
      sqlite.exec("COMMIT");
    } catch (error) {
      // The keychain already holds the new key; put the old one back.
      await this.provider.store(oldRaw);
      throw error;
    }
    this.key = newKey;
    return { secrets: resealed.length };
  }
}

function pack(sealed: Sealed): Buffer {
  return Buffer.concat([Buffer.from(sealed.iv), Buffer.from(sealed.ciphertext)]);
}

function unpack(value: Uint8Array): Sealed {
  return { iv: value.subarray(0, 12), ciphertext: value.subarray(12) };
}
