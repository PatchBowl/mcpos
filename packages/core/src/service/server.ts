import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CatalogEntry } from "@mcpos/catalog-schema";
import { loadCatalog } from "../catalog/index.ts";
import { InstalledRepo } from "../clients/state.ts";
import { DEFAULT_HOST, DEFAULT_PORT } from "../constants.ts";
import { DB_FILE, openStore } from "../store/index.ts";
import { RunsRepo } from "../store/runs.ts";
import { SettingsRepo } from "../store/settings.ts";
import { defaultKeyProvider, type KeyProvider, Vault } from "../vault/index.ts";
import { createApp } from "./app.ts";

export const TOKEN_FILE = "api-token";

/** Reads the API token, creating it (owner-only) on first start. */
export async function ensureToken(dataDir: string): Promise<string> {
  const file = join(dataDir, TOKEN_FILE);
  try {
    const existing = (await readFile(file, "utf8")).trim();
    if (existing.length >= 32) return existing;
  } catch {
    // No token yet.
  }
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("base64url");
  await writeFile(file, `${token}\n`, { mode: 0o600 });
  if (process.platform !== "win32") await chmod(file, 0o600);
  return token;
}

export async function readToken(dataDir: string): Promise<string | undefined> {
  try {
    return (await readFile(join(dataDir, TOKEN_FILE), "utf8")).trim() || undefined;
  } catch {
    return undefined;
  }
}

export function servicePort(env: Record<string, string | undefined> = process.env): number {
  const raw = env.MCPOS_PORT?.trim();
  if (!raw) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`MCPOS_PORT must be a port number, got "${raw}"`);
  }
  return port;
}

export interface StartOptions {
  dataDir: string;
  /** 0 picks a free port (tests). */
  port?: number;
  keyProvider?: KeyProvider;
  /** Replaces the catalogue (tests). */
  entries?: readonly CatalogEntry[];
}

export interface RunningService {
  url: string;
  port: number;
  token: string;
  stop(): Promise<void>;
}

/** Opens the store and vault and serves the API on loopback only. */
export async function startService(options: StartOptions): Promise<RunningService> {
  const { dataDir } = options;
  const token = await ensureToken(dataDir);
  const store = openStore(join(dataDir, DB_FILE));
  let vault: Vault;
  try {
    vault = await Vault.open(store, options.keyProvider ?? defaultKeyProvider(dataDir));
  } catch (error) {
    store.close();
    throw error;
  }
  let entries = options.entries;
  if (!entries) {
    const catalog = await loadCatalog(dataDir);
    if (catalog.warning) console.error(`mcpos: warning: ${catalog.warning}`);
    entries = catalog.entries;
  }
  const catalogEntries = entries;

  const installed = new InstalledRepo(store);
  const app = createApp({
    vault,
    installed: () => installed.list(),
    settings: new SettingsRepo(store),
    runs: new RunsRepo(store),
    entries: () => catalogEntries,
    token,
  });

  const server = Bun.serve({
    hostname: DEFAULT_HOST,
    port: options.port ?? servicePort(),
    fetch: app.fetch,
  });
  const port = server.port ?? 0;
  return {
    url: `http://${DEFAULT_HOST}:${port}`,
    port,
    token,
    stop: async () => {
      await server.stop(true);
      store.close();
    },
  };
}
