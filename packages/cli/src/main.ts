import { CATEGORIES, type CatalogEntry, type Fetch } from "@mcpos/catalog-schema";
import { clients, install, restore, sync, uninstall } from "./clients.ts";
import { logs, runCommand, runs, secrets, serve, settings } from "./commands.ts";
import { doctor, status, testCommand } from "./health.ts";
import { type CliResult, failure, ok, pad, parseOptions, usage } from "./result.ts";
import { ui } from "./ui.ts";

export type { CliResult } from "./result.ts";

import {
  dataDir as defaultDataDir,
  findEntry,
  loadCatalog,
  type PathEnv,
  PRODUCT_NAME,
  refreshCatalog,
  type ServiceClient,
  VERSION,
} from "@mcpos/core";

export interface CliDeps {
  dataDir: string;
  fetch?: Fetch;
  /** Reads a secret value from a hidden prompt or piped stdin. */
  readSecret?: (prompt: string) => Promise<string>;
  /** The service to talk to. Defaults to the one found through the data directory. */
  connect?: () => Promise<ServiceClient>;
  /** Where client configs are looked for. Defaults to this machine's home and platform. */
  pathEnv?: PathEnv;
  /** The executable client entries start. Defaults to this binary when compiled. */
  launcher?: string;
  /** Opens a URL in the default browser (`mcpos ui`). */
  openUrl?: (url: string) => Promise<void>;
}

export const HELP = `${PRODUCT_NAME} ${VERSION}: every MCP server, set up once.

Usage:
  mcpos <command> [options]

Commands:
  serve [--port <n>]                          Start the local mcpOS service (127.0.0.1:7337)
  ui [--no-open]                              Open the web UI (the service must be running)
  run <id>                                    Start a server with its secrets (what clients run)

  catalog list [--category <name>] [--json]   List the servers in the catalogue
  catalog show <id> [--json]                  Show one server: source, runtime, secrets
  catalog refresh [--url <https url>]         Fetch the latest reviewed catalogue

  install <id...> [--client <c,...>]          Add servers to every AI client (--dry-run shows the diff)
  uninstall <id...> [--client <c,...>]        Take servers out of every AI client
  sync [--client <c,...>] [--dry-run]         Bring client configs in line with what is installed
  clients                                     Which AI clients mcpOS found, and whether they are in sync
  clients enable <client> [--path <file>]     Manage a client, optionally at a config file you name
  clients disable <client>                    Stop managing a client and remove mcpOS's entries
  restore [<client>] [--backup <n>]           Put back a config from before mcpOS changed it
  restore --list [<client>]                   List the backups mcpOS has taken

  secrets list <id>                           Show which secrets are set (names only)
  secrets set <id> <KEY>                      Store a secret, read from a hidden prompt or stdin
  secrets rotate <id> <KEY>                   Replace a stored secret with a new value
  secrets delete <id> <KEY>                   Remove a stored secret
  secrets rotate-key                          Re-encrypt every secret under a new master key
  secrets generate-key                        Print a new key for MCPOS_MASTER_KEY

  settings list <id>                          Show a server's settings
  settings set <id> <KEY> <value...>          Set a setting (several values for a path list)
  settings unset <id> <KEY>                   Clear a setting

  status [<id>] [--json]                      Which servers run, which crashed and why
  test <id> [--timeout <s>] [--json]          Start a server and check it answers MCP (lists its tools)
  doctor [--json]                             Find missing runtimes, secrets, and configs changed outside mcpOS
  runs [<id>]                                 Recent starts and exits
  logs <id> [--run <n>] [--limit <n>]         A server's recent stderr and lifecycle lines

  help                                        Show this help
  version                                     Print the version

Options:
  -h, --help     Show this help
  -v, --version  Print the version

Clients: claude-desktop, claude-code, cursor, cline, windsurf, zed, vscode.
mcpOS only ever touches entries named mcpos-<id>, and backs up every file first.
`;

function formatList(entries: readonly CatalogEntry[]): string {
  const idWidth = Math.max(4, ...entries.map((e) => e.id.length)) + 2;
  const catWidth = Math.max(8, ...entries.map((e) => e.category.length)) + 2;
  const lines = [`${pad("ID", idWidth)}${pad("CATEGORY", catWidth)}NAME`];
  for (const entry of entries) {
    lines.push(`${pad(entry.id, idWidth)}${pad(entry.category, catWidth)}${entry.name}`);
  }
  return `${lines.join("\n")}\n`;
}

function quoteArg(arg: string): string {
  return /^[\w@%+=:,./${}-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;
}

function formatEntry(entry: CatalogEntry): string {
  const { source } = entry;
  const where = source.type === "github" ? source.repo : source.package;
  const lines = [
    `${entry.name} (${entry.id})`,
    entry.description.trim(),
    "",
    `Category:   ${entry.category}`,
    `Source:     ${source.type} ${where} ${source.version ?? ""}`.trimEnd(),
    `Runs:       ${[entry.runtime.command, ...entry.runtime.args].map(quoteArg).join(" ")}`,
    `Licence:    ${entry.license}`,
  ];
  if (entry.homepage) lines.push(`Homepage:   ${entry.homepage}`);
  if (entry.maintainer) lines.push(`Maintainer: ${entry.maintainer}`);
  lines.push(`Verified:   ${entry.verified ? "yes" : "no"}`);

  lines.push("", entry.secrets.length > 0 ? "Secrets (stored encrypted):" : "Secrets: none");
  for (const secret of entry.secrets) {
    const need = secret.required ? "required" : "optional";
    lines.push(`  ${secret.key} (${secret.type}, ${need}): ${secret.description}`);
  }
  if (entry.settings.length > 0) {
    lines.push("", "Settings:");
    for (const setting of entry.settings) {
      const need = setting.required ? "required" : "optional";
      const fallback = setting.default !== undefined ? `, default ${setting.default}` : "";
      lines.push(`  ${setting.key} (${setting.type}, ${need}${fallback}): ${setting.description}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

async function catalog(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const [sub, ...rest] = argv;
  let parsed: ReturnType<typeof parseOptions>;
  try {
    parsed = parseOptions(rest, ["category", "url"]);
  } catch (error) {
    return usage((error as Error).message);
  }
  const { positional, options } = parsed;
  const json = options.has("json");

  switch (sub) {
    case "list":
    case undefined: {
      const loaded = await loadCatalog(deps.dataDir);
      const category = options.get("category");
      if (typeof category === "string" && !(CATEGORIES as readonly string[]).includes(category)) {
        return usage(`unknown category "${category}". Use one of: ${CATEGORIES.join(", ")}`);
      }
      const entries =
        typeof category === "string"
          ? loaded.entries.filter((e) => e.category === category)
          : loaded.entries;
      const stderr = loaded.warning ? `mcpos: warning: ${loaded.warning}\n` : "";
      const stdout = json ? `${JSON.stringify(entries, null, 2)}\n` : formatList(entries);
      return { code: 0, stdout, stderr };
    }
    case "show": {
      const [id] = positional;
      if (!id) return usage('catalog show needs a server id, for example "mcpos catalog show git"');
      const loaded = await loadCatalog(deps.dataDir);
      const entry = findEntry(loaded.entries, id);
      if (!entry) {
        return failure(`no server "${id}" in the catalogue. Run "mcpos catalog list" to see them.`);
      }
      return ok(json ? `${JSON.stringify(entry, null, 2)}\n` : formatEntry(entry));
    }
    case "refresh": {
      const url = options.get("url");
      try {
        const result = await refreshCatalog({
          dataDir: deps.dataDir,
          ...(deps.fetch ? { fetch: deps.fetch } : {}),
          ...(typeof url === "string" ? { url } : {}),
        });
        const changes = [
          result.added.length > 0 ? `added ${result.added.join(", ")}` : "",
          result.removed.length > 0 ? `removed ${result.removed.join(", ")}` : "",
        ].filter(Boolean);
        return ok(
          `Catalogue refreshed: ${result.count} server${result.count === 1 ? "" : "s"}${changes.length > 0 ? ` (${changes.join("; ")})` : ""}.\n`,
        );
      } catch (error) {
        return failure((error as Error).message);
      }
    }
    default:
      return usage(`unknown catalog command "${sub}". Use list, show or refresh.`);
  }
}

/** Entry point without the runtime: takes argv after the script name, returns what to print. */
export async function run(
  argv: readonly string[],
  deps: CliDeps = { dataDir: defaultDataDir() },
): Promise<CliResult> {
  const [command, ...rest] = argv;

  if (command === undefined || command === "help" || command === "-h" || command === "--help") {
    return ok(HELP);
  }
  if (command === "version" || command === "-v" || command === "--version") {
    return ok(`${VERSION}\n`);
  }
  if (command === "catalog") return catalog(rest, deps);
  if (command === "serve") return serve(rest, deps);
  if (command === "run") return runCommand(rest, deps);
  if (command === "secrets") return secrets(rest, deps);
  if (command === "settings") return settings(rest, deps);
  if (command === "runs") return runs(rest, deps);
  if (command === "logs") return logs(rest, deps);
  if (command === "install") return install(rest, deps);
  if (command === "uninstall") return uninstall(rest, deps);
  if (command === "sync") return sync(rest, deps);
  if (command === "clients") return clients(rest, deps);
  if (command === "restore") return restore(rest, deps);
  if (command === "status") return status(rest, deps);
  if (command === "test") return testCommand(rest, deps);
  if (command === "doctor") return doctor(rest, deps);
  if (command === "ui") return ui(rest, deps);
  return usage(`unknown command "${command}". Run "mcpos help" for the list.`);
}
