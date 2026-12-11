import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CatalogEntry } from "@mcpos/catalog-schema";
import { loadCatalog } from "../catalog/index.ts";
import { ClientManager } from "../clients/manager.ts";
import { DEFAULT_HOST, DEFAULT_PORT, VERSION } from "../constants.ts";
import { runDoctor } from "../doctor/index.ts";
import { probeServer } from "../launcher/probe.ts";
import type { PathEnv } from "../paths.ts";
import { DB_FILE, openStore } from "../store/index.ts";
import { RunsRepo } from "../store/runs.ts";
import { SettingsRepo } from "../store/settings.ts";
import { defaultKeyProvider, type KeyProvider, Vault } from "../vault/index.ts";
import { createApp } from "./app.ts";
import { ServiceClient } from "./client.ts";
import { LoginCodes, uiAssets } from "./ui.ts";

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

const BIND_HOSTS = new Set(["127.0.0.1", "::1", "localhost", "0.0.0.0", "::"]);

/**
 * The address the service listens on: loopback unless MCPOS_HOST says
 * otherwise. Only the wildcard addresses are accepted besides loopback, for a
 * container whose port is published to the host's loopback (see
 * docker-compose.yml). Requests must still be addressed to localhost and
 * carry the token.
 */
export function serviceHost(env: Record<string, string | undefined> = process.env): string {
  const raw = env.MCPOS_HOST?.trim();
  if (!raw) return DEFAULT_HOST;
  if (!BIND_HOSTS.has(raw)) {
    throw new Error(
      `MCPOS_HOST must be 127.0.0.1, ::1 or localhost (or 0.0.0.0 or :: inside a container), got "${raw}"`,
    );
  }
  return raw;
}

export const isWildcardHost = (host: string) => host === "0.0.0.0" || host === "::";

export interface StartOptions {
  dataDir: string;
  /** 0 picks a free port (tests). */
  port?: number;
  /** The address to listen on; defaults to MCPOS_HOST or 127.0.0.1. */
  host?: string;
  keyProvider?: KeyProvider;
  /** Replaces the catalogue (tests). */
  entries?: readonly CatalogEntry[];
  /** Where client configs live (tests); defaults to this user's. */
  pathEnv?: PathEnv;
  /** The command client entries start (tests); defaults to this binary. */
  launcher?: string;
  /** Replaces the web UI's files (tests). */
  uiAssets?: Map<string, string>;
}

export interface RunningService {
  url: string;
  /** The address it listens on, which is not loopback inside a container. */
  host: string;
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
  let catalogWarning: string | undefined;
  if (!entries) {
    const catalog = await loadCatalog(dataDir);
    if (catalog.warning) console.error(`mcpos: warning: ${catalog.warning}`);
    entries = catalog.entries;
    catalogWarning = catalog.warning;
  }
  const catalogEntries = entries;

  const manager = new ClientManager({
    store,
    dataDir,
    entries: () => catalogEntries,
    ...(options.pathEnv ? { pathEnv: options.pathEnv } : {}),
    ...(options.launcher ? { command: options.launcher } : {}),
  });
  // Tests (mcpos test) and doctor reach this service over HTTP like the CLI does.
  let self: ServiceClient | undefined;
  const app = createApp({
    vault,
    installed: () => manager.installed.list(),
    catalogWarning,
    manage: {
      manager,
      doctor: () =>
        runDoctor({
          dataDir,
          store,
          manager,
          entries: catalogEntries,
          catalogWarning,
          service: async () => ({ running: true, version: VERSION, keySource: vault.keySource }),
          ...(options.pathEnv
            ? { env: options.pathEnv.env, platform: options.pathEnv.platform }
            : {}),
        }),
      probe: (serverId, timeoutMs) =>
        probeServer({ client: self as ServiceClient, serverId, timeoutMs }),
    },
    ui: { assets: options.uiAssets ?? uiAssets(), codes: new LoginCodes() },
    settings: new SettingsRepo(store),
    runs: new RunsRepo(store),
    entries: () => catalogEntries,
    token,
  });

  const server = Bun.serve({
    hostname: options.host ?? serviceHost(),
    port: options.port ?? servicePort(),
    fetch: app.fetch,
  });
  const port = server.port ?? 0;
  self = new ServiceClient(`http://${DEFAULT_HOST}:${port}`, token);
  return {
    url: `http://${DEFAULT_HOST}:${port}`,
    host: options.host ?? serviceHost(),
    port,
    token,
    stop: async () => {
      await server.stop(true);
      store.close();
    },
  };
}
