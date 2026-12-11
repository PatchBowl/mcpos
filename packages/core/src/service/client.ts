import type { Fetch } from "@mcpos/catalog-schema";
import { DEFAULT_HOST } from "../constants.ts";
import type { ServerHealth } from "../health/index.ts";
import type { LaunchPlan } from "../launcher/plan.ts";
import type { LogLine, Run, RunLog } from "../store/runs.ts";
import { readToken, servicePort } from "./server.ts";

export class ServiceUnavailableError extends Error {
  constructor() {
    super('mcpOS is not running. Start it with "mcpos serve", then try again.');
  }
}

export class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface SecretStatus {
  key: string;
  type: string;
  description: string;
  required: boolean;
  docs: string | null;
  set: boolean;
  updatedAt: string | null;
  rotatedAt: string | null;
}

export interface SettingStatus {
  key: string;
  type: string;
  description: string;
  required: boolean;
  default: string | null;
  value: string | null;
}

/** Talks to the local mcpOS service for the CLI and the launcher. */
export class ServiceClient {
  constructor(
    readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  /** Finds the running service through the data directory's token and MCPOS_PORT. */
  static async connect(dataDir: string, fetchImpl?: Fetch): Promise<ServiceClient> {
    const token = await readToken(dataDir);
    if (!token) throw new ServiceUnavailableError();
    return new ServiceClient(`http://${DEFAULT_HOST}:${servicePort()}`, token, fetchImpl);
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ServiceUnavailableError();
    }
    if (response.status === 204) return undefined as T;
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const message = typeof data.error === "string" ? data.error : `HTTP ${response.status}`;
      throw new ServiceError(response.status, message, data);
    }
    return data as T;
  }

  health() {
    return this.call<{ ok: boolean; version: string; keySource: string }>("GET", "/api/health");
  }

  secrets(serverId: string) {
    return this.call<{ secrets: SecretStatus[] }>(
      "GET",
      `/api/servers/${encodeURIComponent(serverId)}/secrets`,
    );
  }

  setSecret(serverId: string, key: string, value: string) {
    return this.call<{ status: "created" | "updated" }>(
      "PUT",
      `/api/servers/${encodeURIComponent(serverId)}/secrets/${encodeURIComponent(key)}`,
      { value },
    );
  }

  rotateSecret(serverId: string, key: string, value: string) {
    return this.call<{ status: "rotated" }>(
      "POST",
      `/api/servers/${encodeURIComponent(serverId)}/secrets/${encodeURIComponent(key)}/rotate`,
      { value },
    );
  }

  deleteSecret(serverId: string, key: string) {
    return this.call<void>(
      "DELETE",
      `/api/servers/${encodeURIComponent(serverId)}/secrets/${encodeURIComponent(key)}`,
    );
  }

  rotateMasterKey() {
    return this.call<{ status: "rotated"; secrets: number }>("POST", "/api/vault/rotate-key");
  }

  settings(serverId: string) {
    return this.call<{ settings: SettingStatus[] }>(
      "GET",
      `/api/servers/${encodeURIComponent(serverId)}/settings`,
    );
  }

  setSetting(serverId: string, key: string, value: string | string[]) {
    return this.call<{ status: "saved" }>(
      "PUT",
      `/api/servers/${encodeURIComponent(serverId)}/settings/${encodeURIComponent(key)}`,
      { value },
    );
  }

  unsetSetting(serverId: string, key: string) {
    return this.call<void>(
      "DELETE",
      `/api/servers/${encodeURIComponent(serverId)}/settings/${encodeURIComponent(key)}`,
    );
  }

  launch(serverId: string) {
    return this.call<LaunchPlan & { runId: number }>(
      "POST",
      `/api/servers/${encodeURIComponent(serverId)}/launch`,
    );
  }

  started(runId: number, pid: number, host?: string) {
    return this.call<void>("POST", `/api/runs/${runId}/started`, {
      pid,
      ...(host ? { host } : {}),
    });
  }

  log(runId: number, lines: LogLine[]) {
    return this.call<void>("POST", `/api/runs/${runId}/logs`, { lines });
  }

  exited(
    runId: number,
    result: { exitCode: number | null; signal: string | null; error?: string; stopped?: boolean },
  ) {
    return this.call<void>("POST", `/api/runs/${runId}/exit`, result);
  }

  status(serverId?: string) {
    const query = serverId ? `?server=${encodeURIComponent(serverId)}` : "";
    return this.call<{ servers: ServerHealth[] }>("GET", `/api/status${query}`);
  }

  /** A one-time code the web UI trades for the token (see `mcpos ui`). */
  uiCode() {
    return this.call<{ code: string }>("POST", "/api/ui/code");
  }

  runs(serverId?: string) {
    const query = serverId ? `?server=${encodeURIComponent(serverId)}` : "";
    return this.call<{ runs: Run[] }>("GET", `/api/runs${query}`);
  }

  logs(options: { serverId?: string; runId?: number; limit?: number } = {}) {
    const params = new URLSearchParams();
    if (options.serverId) params.set("server", options.serverId);
    if (options.runId) params.set("run", String(options.runId));
    if (options.limit) params.set("limit", String(options.limit));
    const query = params.size > 0 ? `?${params}` : "";
    return this.call<{ logs: RunLog[] }>("GET", `/api/logs${query}`);
  }
}
