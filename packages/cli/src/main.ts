import { CATEGORIES, type CatalogEntry, type Fetch } from "@mcpos/catalog-schema";
import {
  dataDir as defaultDataDir,
  findEntry,
  loadCatalog,
  PRODUCT_NAME,
  refreshCatalog,
  VERSION,
} from "@mcpos/core";

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CliDeps {
  dataDir: string;
  fetch?: Fetch;
}

export const HELP = `${PRODUCT_NAME} ${VERSION}: every MCP server, set up once.

Usage:
  mcpos <command> [options]

Commands:
  catalog list [--category <name>] [--json]   List the servers in the catalogue
  catalog show <id> [--json]                  Show one server: source, runtime, secrets
  catalog refresh [--url <https url>]         Fetch the latest reviewed catalogue
  help                                        Show this help
  version                                     Print the version

Options:
  -h, --help     Show this help
  -v, --version  Print the version

More commands arrive with each milestone: secrets, run, sync, doctor, ui.
`;

const ok = (stdout: string): CliResult => ({ code: 0, stdout, stderr: "" });
const usage = (message: string): CliResult => ({
  code: 2,
  stdout: "",
  stderr: `mcpos: ${message}\n`,
});
const failure = (message: string): CliResult => ({
  code: 1,
  stdout: "",
  stderr: `mcpos: ${message}\n`,
});

/** Splits `--flag value` and `--flag=value` options from positional arguments. */
function parseOptions(argv: readonly string[], valued: readonly string[]) {
  const positional: string[] = [];
  const options = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split("=", 2) as [string, string | undefined];
    if (valued.includes(name)) {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new Error(`--${name} needs a value`);
      options.set(name, value);
    } else {
      options.set(name, true);
    }
  }
  return { positional, options };
}

function pad(text: string, width: number): string {
  return text.length >= width ? `${text} ` : text.padEnd(width);
}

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
  return usage(`unknown command "${command}". Run "mcpos help" for the list.`);
}
