import { statSync } from "node:fs";
import { join } from "node:path";
import type { CatalogEntry } from "@mcpos/catalog-schema";
import type { ClientManager } from "../clients/manager.ts";
import { formatDuration, type HealthOptions, serverHealth } from "../health/index.ts";
import { RUNTIME_HINTS, resolveCommand } from "../launcher/resolve.ts";
import { TOKEN_FILE } from "../service/server.ts";
import type { Store } from "../store/index.ts";
import { DB_FILE } from "../store/index.ts";
import { RunsRepo } from "../store/runs.ts";
import { secrets as secretsTable } from "../store/schema.ts";
import { SettingsRepo } from "../store/settings.ts";

export type CheckStatus = "ok" | "warn" | "fail";

export interface Check {
  /** Stable id for scripts and the UI, such as "runtime:npx" or "client:cursor". */
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  /** The command or step that fixes it. */
  fix?: string;
}

export type ServiceProbe =
  | { running: true; version: string; keySource: string }
  | { running: false };

export interface DoctorDeps {
  dataDir: string;
  store: Store;
  manager: ClientManager;
  entries: readonly CatalogEntry[];
  /** A warning from loading the catalogue, such as a broken cache. */
  catalogWarning?: string | undefined;
  service: () => Promise<ServiceProbe>;
  env?: Record<string, string | undefined>;
  /** Runs a short command, for `docker info`. Resolves with its exit code. */
  exec?: (argv: string[], timeoutMs: number) => Promise<number | null>;
  platform?: NodeJS.Platform;
  health?: HealthOptions;
}

async function defaultExec(argv: string[], timeoutMs: number): Promise<number | null> {
  try {
    const child = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    const code = await child.exited;
    clearTimeout(timer);
    return child.signalCode ? null : code;
  } catch {
    return null;
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * `mcpos doctor`: everything that stops a server from starting, or shows that
 * something changed behind mcpOS's back. Read-only: it fixes nothing itself,
 * apart from marking runs whose launcher vanished as failed.
 */
export async function runDoctor(deps: DoctorDeps): Promise<Check[]> {
  const checks: Check[] = [];
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const installed = deps.manager.installed.list();
  const byId = new Map(deps.entries.map((e) => [e.id, e]));

  // The service: without it, `mcpos run` refuses to start anything.
  const service = await deps.service();
  checks.push(
    service.running
      ? {
          id: "service",
          title: "mcpOS service",
          status: "ok",
          detail: `running (${service.version}), master key from ${service.keySource}`,
        }
      : {
          id: "service",
          title: "mcpOS service",
          status: installed.length > 0 ? "fail" : "warn",
          detail: "not running, so clients cannot start any mcpOS server",
          fix: "mcpos serve",
        },
  );

  // The catalogue and what is installed from it.
  if (deps.catalogWarning) {
    checks.push({
      id: "catalogue",
      title: "Catalogue",
      status: "warn",
      detail: deps.catalogWarning,
      fix: "mcpos catalog refresh",
    });
  }
  const unknown = installed.filter((id) => !byId.has(id));
  checks.push(
    installed.length === 0
      ? {
          id: "installed",
          title: "Installed servers",
          status: "ok",
          detail: "none yet",
          fix: "mcpos install <id>",
        }
      : unknown.length > 0
        ? {
            id: "installed",
            title: "Installed servers",
            status: "warn",
            detail: `no longer in the catalogue: ${unknown.join(", ")}`,
            fix: `mcpos uninstall ${unknown.join(" ")}`,
          }
        : {
            id: "installed",
            title: "Installed servers",
            status: "ok",
            detail: installed.join(", "),
          },
  );
  const entries = installed.map((id) => byId.get(id)).filter((e) => e !== undefined);

  // Runtimes: npx, uvx, docker, found the way the launcher looks for them.
  const users = new Map<string, string[]>();
  for (const entry of entries) {
    users.set(entry.runtime.command, [...(users.get(entry.runtime.command) ?? []), entry.id]);
  }
  for (const [command, ids] of [...users].sort(([a], [b]) => a.localeCompare(b))) {
    const found = resolveCommand(command, env, { platform });
    const id = `runtime:${command}`;
    const title = `Runtime ${command}`;
    if (!found) {
      checks.push({
        id,
        title,
        status: "fail",
        detail: `not found; needed by ${ids.join(", ")}`,
        fix: RUNTIME_HINTS[command] ?? `Install ${command}.`,
      });
      continue;
    }
    checks.push({
      id,
      title,
      status: "ok",
      detail:
        found.via === "path"
          ? found.path
          : `${found.path} (not on this PATH; the launcher finds it in the usual install folders)`,
    });
    if (command === "docker") {
      const code = await (deps.exec ?? defaultExec)(
        [found.path, "info", "--format", "{{.ServerVersion}}"],
        5000,
      );
      if (code !== 0) {
        checks.push({
          id: "docker-daemon",
          title: "Docker engine",
          status: "fail",
          detail: `Docker is installed but not answering; ${ids.join(", ")} cannot start`,
          fix: "Start Docker Desktop (or the docker service) and try again.",
        });
      }
    }
  }

  // Secrets and settings each installed server needs before it can start.
  const stored = new Set(
    deps.store.db
      .select({ serverId: secretsTable.serverId, key: secretsTable.key })
      .from(secretsTable)
      .all()
      .map((s) => `${s.serverId}/${s.key}`),
  );
  const settings = new SettingsRepo(deps.store);
  for (const entry of entries) {
    const values = settings.values(entry.id);
    const missing = [
      ...entry.secrets
        .filter((s) => s.required && !stored.has(`${entry.id}/${s.key}`))
        .map((s) => `mcpos secrets set ${entry.id} ${s.key}`),
      ...entry.settings
        .filter((s) => s.required && s.default === undefined && !values.has(s.key))
        .map(
          (s) =>
            `mcpos settings set ${entry.id} ${s.key} <${s.type === "path-list" ? "paths" : "value"}>`,
        ),
    ];
    if (missing.length > 0) {
      checks.push({
        id: `inputs:${entry.id}`,
        title: `${entry.name} inputs`,
        status: "fail",
        detail: `${plural(missing.length, "required value")} not set, so it will not start`,
        fix: missing.join("\n"),
      });
    }
  }
  if (entries.length > 0 && !checks.some((c) => c.id.startsWith("inputs:"))) {
    checks.push({
      id: "inputs",
      title: "Secrets and settings",
      status: "ok",
      detail: "every installed server has what it needs",
    });
  }

  // Client configs: entries edited, removed or left behind outside mcpOS.
  const results = await deps.manager.sync({ dryRun: true });
  if (results.length === 0) {
    checks.push({
      id: "clients",
      title: "AI clients",
      status: "warn",
      detail: "no AI clients found to write to",
      fix: "mcpos clients enable <client> --path <file>",
    });
  }
  for (const r of results) {
    const id = `client:${r.client}`;
    if (r.status === "error") {
      checks.push({ id, title: r.name, status: "fail", detail: r.error ?? "cannot be read" });
    } else if (r.status === "planned") {
      const parts = [
        ["add", "missing"],
        ["update", "edited outside mcpOS"],
        ["remove", "left over from servers no longer installed"],
      ]
        .map(([kind, words]) => {
          const keys = r.changes.filter((c) => c.kind === kind).map((c) => c.key);
          return keys.length > 0 ? `${keys.join(", ")} ${words}` : "";
        })
        .filter(Boolean);
      checks.push({
        id,
        title: r.name,
        status: "warn",
        detail: `out of sync: ${parts.join("; ")}`,
        fix: `mcpos sync --client ${r.client}`,
      });
    } else {
      checks.push({ id, title: r.name, status: "ok", detail: `in sync (${r.path})` });
    }
  }

  // Recent crashes, with the reason mcpOS has for each.
  const health = serverHealth(new RunsRepo(deps.store), installed, deps.health);
  for (const h of health.filter((h) => h.crashes24h > 0)) {
    const reason =
      h.error ?? h.lastStderr ?? (h.exitCode !== null ? `exit code ${h.exitCode}` : h.signal);
    const state =
      h.state === "running"
        ? `running again for ${formatDuration(h.uptimeMs ?? 0)}`
        : `now ${h.state}`;
    checks.push({
      id: `crashes:${h.serverId}`,
      title: `${byId.get(h.serverId)?.name ?? h.serverId} crashes`,
      status: "warn",
      detail: `${plural(h.crashes24h, "crash")} in the last 24 hours, ${state}${reason ? `; last: ${reason}` : ""}`,
      fix: `mcpos logs ${h.serverId}`,
    });
  }

  // The data directory holds ciphertext and the API token: owner-only.
  if (platform !== "win32") {
    const loose: string[] = [];
    for (const [path, want] of [
      [deps.dataDir, 0o700],
      [join(deps.dataDir, DB_FILE), 0o600],
      [join(deps.dataDir, TOKEN_FILE), 0o600],
    ] as const) {
      try {
        const mode = statSync(path).mode & 0o777;
        if (mode & 0o077)
          loose.push(`${path} is ${mode.toString(8)}, expected ${want.toString(8)}`);
      } catch {
        // Not created yet.
      }
    }
    checks.push(
      loose.length > 0
        ? {
            id: "permissions",
            title: "Data directory permissions",
            status: "warn",
            detail: loose.join("; "),
            fix: `chmod 700 "${deps.dataDir}" && chmod 600 "${deps.dataDir}"/*`,
          }
        : {
            id: "permissions",
            title: "Data directory permissions",
            status: "ok",
            detail: "owner-only",
          },
    );
  }

  return checks;
}
