import { join, sep } from "node:path";
import type { CatalogEntry } from "@mcpos/catalog-schema";
import {
  ClientManager,
  type ClientResult,
  DB_FILE,
  loadCatalog,
  openStore,
  type RestoreResult,
  UnknownClientError,
  UnknownServerError,
} from "@mcpos/core";
import type { CliDeps } from "./main.ts";
import { type CliResult, failure, ok, pad, parseOptions, usage } from "./result.ts";

/** Opens the state database and catalogue, and closes them however the command ends. */
async function withManager(
  deps: CliDeps,
  action: (manager: ClientManager, entries: readonly CatalogEntry[]) => Promise<CliResult>,
): Promise<CliResult> {
  const { entries } = await loadCatalog(deps.dataDir);
  const store = openStore(join(deps.dataDir, DB_FILE));
  try {
    const manager = new ClientManager({
      store,
      dataDir: deps.dataDir,
      entries: () => entries,
      ...(deps.pathEnv ? { pathEnv: deps.pathEnv } : {}),
      ...(deps.launcher ? { command: deps.launcher } : {}),
    });
    return await action(manager, entries);
  } catch (error) {
    if (error instanceof UnknownClientError || error instanceof UnknownServerError) {
      return failure(error.message);
    }
    throw error;
  } finally {
    store.close();
  }
}

function home(deps: CliDeps): string {
  return deps.pathEnv?.home ?? process.env.HOME ?? process.env.USERPROFILE ?? "";
}

/** Shortens a path under the home folder to ~/..., as people read them. */
function tilde(path: string, homeDir: string): string {
  if (!homeDir) return path;
  if (path === homeDir) return "~";
  return path.startsWith(homeDir + sep) || path.startsWith(`${homeDir}/`)
    ? `~${path.slice(homeDir.length)}`
    : path;
}

/** The --client option: one id or several separated by commas. */
function clientList(value: string | true | undefined): string[] | undefined {
  if (typeof value !== "string") return undefined;
  return value
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

function summary(result: ClientResult, planned: boolean): string {
  const verbs = planned
    ? { add: "would add", update: "would update", remove: "would remove" }
    : { add: "added", update: "updated", remove: "removed" };
  const parts: string[] = [];
  for (const kind of ["add", "update", "remove"] as const) {
    const keys = result.changes.filter((c) => c.kind === kind).map((c) => c.key);
    if (keys.length > 0) parts.push(`${verbs[kind]} ${keys.join(", ")}`);
  }
  return parts.join("; ");
}

const NO_CLIENTS =
  'no AI clients found to write to. Run "mcpos clients" to see where mcpOS looked, or point it at a config file with "mcpos clients enable <client> --path <file>".';

/** Prints one line per client, the diff on a dry run, and what to do next. */
function report(results: readonly ClientResult[], deps: CliDeps, footer: string[] = []): CliResult {
  if (results.length === 0) return failure(NO_CLIENTS);
  const homeDir = home(deps);
  const out: string[] = [];
  const err: string[] = [];
  for (const r of results) {
    const where = tilde(r.path, homeDir);
    if (r.status === "error") err.push(`mcpos: ${r.name}: ${r.error}`);
    else if (r.status === "unchanged") out.push(`${r.name}: already in sync (${where})`);
    else if (r.status === "planned") out.push(`${r.name}: ${summary(r, true)} (${where})`, r.diff);
    else out.push(`${r.name}: ${summary(r, false)} (${where})`);
  }
  const written = results.some((r) => r.status === "written");
  const planned = results.some((r) => r.status === "planned");
  if (planned) out.push("Dry run: nothing was written.");
  if (written) {
    out.push(
      'Restart the changed clients (or reload their MCP servers) to pick this up. "mcpos restore" undoes it.',
    );
  }
  out.push(...footer);
  return {
    code: err.length > 0 ? 1 : 0,
    stdout: out.length > 0 ? `${out.join("\n").replace(/\n+$/, "")}\n` : "",
    stderr: err.length > 0 ? `${err.join("\n")}\n` : "",
  };
}

/** What a newly installed server still needs before `mcpos run` will start it. */
function nextSteps(ids: readonly string[], entries: readonly CatalogEntry[]): string[] {
  const lines: string[] = [];
  for (const id of ids) {
    const entry = entries.find((e) => e.id === id);
    if (!entry) continue;
    for (const s of entry.secrets.filter((s) => s.required)) {
      lines.push(`  mcpos secrets set ${id} ${s.key}`);
    }
    for (const s of entry.settings.filter((s) => s.required && s.default === undefined)) {
      lines.push(
        `  mcpos settings set ${id} ${s.key} <${s.type === "path-list" ? "paths" : "value"}>`,
      );
    }
  }
  return lines.length > 0
    ? ["Before the first start, with mcpOS running (mcpos serve):", ...lines]
    : [];
}

function parse(argv: readonly string[], valued: readonly string[]) {
  try {
    return parseOptions(argv, valued);
  } catch (error) {
    return usage((error as Error).message);
  }
}

export async function install(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const parsed = parse(argv, ["client"]);
  if ("code" in parsed) return parsed;
  const ids = parsed.positional;
  if (ids.length === 0)
    return usage('install needs a server id, for example "mcpos install github"');
  const dryRun = parsed.options.has("dry-run");
  const clients = clientList(parsed.options.get("client"));
  return withManager(deps, async (manager, entries) => {
    const results = await manager.install(ids, { dryRun, ...(clients ? { clients } : {}) });
    return report(results, deps, dryRun ? [] : nextSteps(ids, entries));
  });
}

export async function uninstall(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const parsed = parse(argv, ["client"]);
  if ("code" in parsed) return parsed;
  const ids = parsed.positional;
  if (ids.length === 0)
    return usage('uninstall needs a server id, for example "mcpos uninstall github"');
  const dryRun = parsed.options.has("dry-run");
  const clients = clientList(parsed.options.get("client"));
  return withManager(deps, async (manager) =>
    report(await manager.uninstall(ids, { dryRun, ...(clients ? { clients } : {}) }), deps),
  );
}

export async function sync(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const parsed = parse(argv, ["client"]);
  if ("code" in parsed) return parsed;
  if (parsed.positional.length > 0)
    return usage("sync takes no arguments; use --client to pick clients");
  const dryRun = parsed.options.has("dry-run");
  const clients = clientList(parsed.options.get("client"));
  return withManager(deps, async (manager) =>
    report(await manager.sync({ dryRun, ...(clients ? { clients } : {}) }), deps),
  );
}

function table(rows: string[][]): string {
  const widths =
    rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)) + 2) ?? [];
  return `${rows
    .map((r) =>
      r
        .map((cell, i) => (i === r.length - 1 ? cell : pad(cell, widths[i] ?? 0)))
        .join("")
        .trimEnd(),
    )
    .join("\n")}\n`;
}

export async function clients(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const [sub, ...rest] = argv;
  const parsed = parse(rest, ["path"]);
  if ("code" in parsed) return parsed;
  const homeDir = home(deps);

  switch (sub) {
    case undefined:
    case "list":
      return withManager(deps, async (manager) => {
        const installed = manager.installed.list();
        const planned = new Map(
          (await manager.sync({ dryRun: true })).map((r) => [r.client, r] as const),
        );
        const rows = [["CLIENT", "STATUS", "CONFIG"]];
        for (const s of manager.status()) {
          const result = planned.get(s.id);
          const status = !s.enabled
            ? s.detected
              ? "off"
              : "not found"
            : result?.status === "error"
              ? "error"
              : result?.status === "planned"
                ? `${result.changes.length} to change`
                : "in sync";
          rows.push([s.id, status, tilde(s.configPath, homeDir)]);
        }
        const head = `Installed servers: ${installed.length > 0 ? installed.join(", ") : 'none yet (add one with "mcpos install <id>")'}\n\n`;
        const errors = [...planned.values()]
          .filter((r) => r.status === "error")
          .map((r) => `mcpos: ${r.name}: ${r.error}\n`)
          .join("");
        return { code: 0, stdout: head + table(rows), stderr: errors };
      });

    case "enable": {
      const [id] = parsed.positional;
      if (!id)
        return usage('clients enable needs a client, for example "mcpos clients enable zed"');
      const path = parsed.options.get("path");
      return withManager(deps, async (manager) => {
        const status = manager.enable(id, typeof path === "string" ? path : undefined);
        const found = status.detected || status.pathSource === "custom";
        return ok(
          `${status.name} is on; mcpOS writes to ${tilde(status.configPath, homeDir)}.${found ? "" : ` It was not found there; pass --path if it keeps its config elsewhere.`} Run "mcpos sync" to write the installed servers now.\n`,
        );
      });
    }

    case "disable": {
      const [id] = parsed.positional;
      if (!id)
        return usage('clients disable needs a client, for example "mcpos clients disable zed"');
      const dryRun = parsed.options.has("dry-run");
      return withManager(deps, async (manager) => {
        const result = await manager.disable(id, { dryRun });
        const printed = report([result], deps);
        if (result.status === "error" || dryRun) return printed;
        return {
          ...printed,
          stdout: `${printed.stdout}${result.name} is off; mcpOS will leave it alone.\n`,
        };
      });
    }

    default:
      return usage(`unknown clients command "${sub}". Use list, enable or disable.`);
  }
}

function restoreReport(results: readonly RestoreResult[], deps: CliDeps): CliResult {
  const homeDir = home(deps);
  const out: string[] = [];
  const err: string[] = [];
  for (const r of results) {
    const where = tilde(r.path, homeDir);
    const what = r.from.existed
      ? `the copy from ${r.from.createdAt.replace("T", " ").slice(0, 19)}`
      : "no file (mcpOS created it)";
    if (r.status === "error") err.push(`mcpos: ${r.name}: ${r.error}`);
    else if (r.status === "unchanged")
      out.push(`${r.name}: already matches backup ${r.from.id} (${where})`);
    else if (r.status === "planned")
      out.push(`${r.name}: would put back ${what} (${where})`, r.diff);
    else
      out.push(
        `${r.name}: put back ${what} (${where}); the file before this is backup ${r.backupId}`,
      );
  }
  if (results.some((r) => r.status === "planned")) out.push("Dry run: nothing was written.");
  return {
    code: err.length > 0 ? 1 : 0,
    stdout: out.length > 0 ? `${out.join("\n").replace(/\n+$/, "")}\n` : "",
    stderr: err.length > 0 ? `${err.join("\n")}\n` : "",
  };
}

export async function restore(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const parsed = parse(argv, ["backup"]);
  if ("code" in parsed) return parsed;
  const [client] = parsed.positional;
  const homeDir = home(deps);

  if (parsed.options.has("list")) {
    return withManager(deps, async (manager) => {
      const list = manager.backups.list(client ? manager.adapter(client).id : undefined);
      if (list.length === 0) return ok("No backups yet.\n");
      const rows = [["BACKUP", "CLIENT", "TAKEN", "BEFORE", "FILE"]];
      for (const b of list) {
        rows.push([
          String(b.id),
          b.clientId,
          b.createdAt.replace("T", " ").slice(0, 19),
          b.reason,
          `${tilde(b.configPath, homeDir)}${b.existed ? "" : " (did not exist)"}`,
        ]);
      }
      return ok(table(rows));
    });
  }

  const raw = parsed.options.get("backup");
  let backupId: number | undefined;
  if (typeof raw === "string") {
    backupId = Number(raw);
    if (!Number.isInteger(backupId) || backupId < 1) return usage("--backup takes a backup number");
  }
  const dryRun = parsed.options.has("dry-run");
  return withManager(deps, async (manager) => {
    try {
      const results = await manager.restore({
        dryRun,
        ...(client ? { client } : {}),
        ...(backupId !== undefined ? { backupId } : {}),
      });
      return restoreReport(results, deps);
    } catch (error) {
      if (error instanceof UnknownClientError) throw error;
      return failure((error as Error).message);
    }
  });
}
