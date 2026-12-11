// The mcpOS service API as the web UI uses it. The token comes from a one-time
// code that `mcpos ui` puts in the URL fragment; it is kept for this tab's
// session only and sent as a bearer header, never in a URL.

const TOKEN_KEY = "mcpos.token";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function hasToken(): boolean {
  return sessionStorage.getItem(TOKEN_KEY) !== null;
}

export const SIGNED_OUT = "mcpos:signed-out";

/** Forgets the token; the app listens for the event and shows the sign-in page. */
export function signOut(): void {
  sessionStorage.removeItem(TOKEN_KEY);
  window.dispatchEvent(new Event(SIGNED_OUT));
}

const exchanges = new Map<string, Promise<string>>();
let latest: Promise<string> | undefined;

/**
 * Trades a `#code=` from `mcpos ui` for the token, then removes it from the
 * address bar. Each code is exchanged once; a second caller with the same code
 * (React's development double render) waits for the same exchange.
 */
export function signInFromUrl(): Promise<"signed-in" | "no-code" | string> {
  const code = /(?:^#|&)code=([A-Za-z0-9_-]+)/.exec(window.location.hash)?.[1];
  // No code left in the address bar, but one is still being exchanged: wait for it.
  if (!code) return latest ?? Promise.resolve("no-code");
  history.replaceState(null, "", `${window.location.pathname}#/`);
  let exchange = exchanges.get(code);
  if (!exchange) {
    exchange = exchangeCode(code);
    exchanges.set(code, exchange);
  }
  latest = exchange;
  return exchange;
}

async function exchangeCode(code: string): Promise<string> {
  const res = await fetch("/api/ui/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!res.ok || !body.token) return body.error ?? "sign-in failed";
  sessionStorage.setItem(TOKEN_KEY, body.token);
  return "signed-in";
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = sessionStorage.getItem(TOKEN_KEY) ?? "";
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'mcpOS is not answering. Is "mcpos serve" still running?');
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status === 401) signOut();
    throw new ApiError(res.status, String(data.error ?? `request failed (${res.status})`), data);
  }
  return data as T;
}

const q = encodeURIComponent;

// Shapes returned by the service (see packages/core).

export interface SecretSpec {
  key: string;
  description: string;
  type?: string;
  required: boolean;
  docs?: string;
}

export interface SettingSpec {
  key: string;
  description: string;
  type: "string" | "path" | "path-list" | "url";
  required: boolean;
  default?: string;
}

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  source: { type: string; package?: string; repo?: string; version?: string };
  runtime: { command: string; args: string[] };
  license: string;
  homepage?: string;
  maintainer?: string;
  secrets: SecretSpec[];
  settings: SettingSpec[];
  tags: string[];
  verified: boolean;
}

export interface ServerHealth {
  serverId: string;
  installed: boolean;
  state: "running" | "stopped" | "crashed" | "never";
  active: number;
  pid: number | null;
  runs: number;
  crashes: number;
  crashes24h: number;
  lastStartedAt: string | null;
  lastEndedAt: string | null;
  uptimeMs: number | null;
  lastRunMs: number | null;
  exitCode: number | null;
  signal: string | null;
  error: string | null;
  lastStderr: string | null;
}

export interface Check {
  id: string;
  title: string;
  status: "ok" | "warn" | "fail";
  detail: string;
  fix?: string;
}

export interface ClientStatus {
  id: string;
  name: string;
  detected: boolean;
  enabled: boolean;
  configPath: string;
  pathSource: "custom" | "found" | "default";
}

export interface Change {
  kind: "add" | "update" | "remove";
  key: string;
  serverId: string;
}

export interface ClientResult {
  client: string;
  name: string;
  path: string;
  status: "unchanged" | "planned" | "written" | "error";
  changes: Change[];
  diff: string;
  backupId?: number;
  error?: string;
}

export interface Backup {
  id: number;
  clientId: string;
  configPath: string;
  existed: boolean;
  reason: "sync" | "restore";
  batch: string;
  createdAt: string;
}

export interface RestoreResult {
  client: string;
  name: string;
  path: string;
  status: "unchanged" | "planned" | "restored" | "error";
  diff: string;
  error?: string;
}

export interface SecretState {
  key: string;
  type: string | null;
  description: string;
  required: boolean;
  docs: string | null;
  set: boolean;
  updatedAt: string | null;
  rotatedAt: string | null;
}

export interface SettingState {
  key: string;
  type: SettingSpec["type"];
  description: string;
  required: boolean;
  default: string | null;
  value: string | null;
}

export interface LogEntry {
  id: number;
  runId: number;
  serverId: string;
  stream: "stderr" | "event";
  line: string;
  at: string;
}

export interface ProbeResult {
  ok: boolean;
  serverId: string;
  server: { name: string; version: string } | null;
  protocolVersion: string | null;
  tools: { name: string; description?: string }[];
  timings: { initializeMs: number | null; toolsMs: number | null; totalMs: number };
  error: string | null;
  stderr: string[];
}

export const api = {
  catalog: () =>
    call<{ entries: CatalogEntry[]; installed: string[]; warning: string | null }>(
      "GET",
      "/api/catalog",
    ),
  status: () => call<{ servers: ServerHealth[] }>("GET", "/api/status"),
  serverStatus: (id: string) =>
    call<{ servers: ServerHealth[] }>("GET", `/api/status?server=${q(id)}`),
  doctor: () => call<{ checks: Check[] }>("GET", "/api/doctor"),

  install: (ids: string[], dryRun = false) =>
    call<{ installed: string[]; results: ClientResult[] }>("POST", "/api/installed", {
      ids,
      dryRun,
    }),
  uninstall: (id: string, dryRun = false) =>
    call<{ installed: string[]; results: ClientResult[] }>(
      "DELETE",
      `/api/installed/${q(id)}${dryRun ? "?dryRun=true" : ""}`,
    ),

  clients: () => call<{ clients: ClientStatus[] }>("GET", "/api/clients"),
  sync: (options: { clients?: string[]; dryRun?: boolean } = {}) =>
    call<{ results: ClientResult[] }>("POST", "/api/clients/sync", options),
  enableClient: (id: string, path?: string) =>
    call<{ client: ClientStatus }>("POST", `/api/clients/${q(id)}/enable`, path ? { path } : {}),
  disableClient: (id: string) =>
    call<{ result: ClientResult }>("POST", `/api/clients/${q(id)}/disable`, {}),
  backups: (client?: string) =>
    call<{ backups: Backup[] }>("GET", `/api/backups${client ? `?client=${q(client)}` : ""}`),
  restore: (options: { backupId?: number; client?: string; dryRun?: boolean }) =>
    call<{ results: RestoreResult[] }>("POST", "/api/restore", options),

  secrets: (id: string) => call<{ secrets: SecretState[] }>("GET", `/api/servers/${q(id)}/secrets`),
  setSecret: (id: string, key: string, value: string) =>
    call<{ status: string }>("PUT", `/api/servers/${q(id)}/secrets/${q(key)}`, { value }),
  deleteSecret: (id: string, key: string) =>
    call<void>("DELETE", `/api/servers/${q(id)}/secrets/${q(key)}`),

  settings: (id: string) =>
    call<{ settings: SettingState[] }>("GET", `/api/servers/${q(id)}/settings`),
  setSetting: (id: string, key: string, value: string | string[]) =>
    call<{ status: string }>("PUT", `/api/servers/${q(id)}/settings/${q(key)}`, { value }),
  unsetSetting: (id: string, key: string) =>
    call<void>("DELETE", `/api/servers/${q(id)}/settings/${q(key)}`),

  logs: (options: { server?: string; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (options.server) params.set("server", options.server);
    params.set("limit", String(options.limit ?? 200));
    return call<{ logs: LogEntry[] }>("GET", `/api/logs?${params}`);
  },
  test: (id: string, timeoutSeconds = 60) =>
    call<ProbeResult>("POST", `/api/servers/${q(id)}/test`, { timeoutSeconds }),
};
