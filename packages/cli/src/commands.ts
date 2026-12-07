import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  encodeKey,
  generateRawKey,
  LaunchRefused,
  runServer,
  ServiceClient,
  ServiceError,
  ServiceUnavailableError,
  startService,
  VaultKeyError,
  VERSION,
} from "@mcpos/core";
import { readSecretValue } from "./input.ts";
import type { CliDeps } from "./main.ts";
import { type CliResult, failure, ok, pad, parseOptions, usage } from "./result.ts";

const connect = (deps: CliDeps) =>
  deps.connect?.() ?? ServiceClient.connect(deps.dataDir, deps.fetch);

/** Turns service errors into a one-line message and exit code 1. */
async function withService(
  deps: CliDeps,
  action: (client: ServiceClient) => Promise<CliResult>,
): Promise<CliResult> {
  try {
    return await action(await connect(deps));
  } catch (error) {
    if (error instanceof ServiceUnavailableError || error instanceof ServiceError) {
      return failure(error.message);
    }
    throw error;
  }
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

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "-");

export async function serve(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  let port: number | undefined;
  try {
    const raw = parseOptions(argv, ["port"]).options.get("port");
    if (typeof raw === "string") {
      port = Number(raw);
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        return usage("--port must be a port number");
    }
  } catch (error) {
    return usage((error as Error).message);
  }

  let service: Awaited<ReturnType<typeof startService>>;
  try {
    service = await startService({ dataDir: deps.dataDir, ...(port ? { port } : {}) });
  } catch (error) {
    if (error instanceof VaultKeyError) return failure(error.message);
    const code = (error as { code?: string }).code;
    if (code === "EADDRINUSE") {
      return failure(
        `port ${port ?? "7337"} is already in use. Is mcpOS already running? Otherwise pick another port with --port or MCPOS_PORT.`,
      );
    }
    return failure((error as Error).message);
  }

  process.stderr.write(`mcpOS ${VERSION} listening on ${service.url}. Press Ctrl+C to stop.\n`);
  await new Promise<void>((done) => {
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      done();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
  await service.stop();
  return { code: 0, stdout: "", stderr: "mcpOS stopped.\n" };
}

/** Never prints to stdout: that is the MCP channel between the client and the server. */
export async function runCommand(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const [id, ...extra] = argv;
  if (!id || extra.length > 0) return usage('run takes one server id, for example "mcpos run git"');
  try {
    const client = await connect(deps);
    await client.health();
    const code = await runServer({ serverId: id, client });
    return { code, stdout: "", stderr: "" };
  } catch (error) {
    if (
      error instanceof ServiceUnavailableError ||
      error instanceof ServiceError ||
      error instanceof LaunchRefused
    ) {
      return failure(error.message);
    }
    throw error;
  }
}

export async function secrets(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const [sub, id, key, ...extra] = argv;
  const read = deps.readSecret ?? readSecretValue;
  const needKey = (verb: string) =>
    usage(
      `secrets ${verb} needs a server id and a key, for example "mcpos secrets ${verb} github GITHUB_PERSONAL_ACCESS_TOKEN"`,
    );

  switch (sub) {
    case "generate-key":
      return ok(`${encodeKey(generateRawKey())}\n`);

    case "rotate-key":
      return withService(deps, async (client) => {
        const result = await client.rotateMasterKey();
        return ok(`Master key rotated; ${result.secrets} secret(s) re-encrypted.\n`);
      });

    case "list": {
      if (!id)
        return usage('secrets list needs a server id, for example "mcpos secrets list github"');
      return withService(deps, async (client) => {
        const { secrets: list } = await client.secrets(id);
        if (list.length === 0) return ok(`${id} needs no secrets.\n`);
        const rows = [["KEY", "TYPE", "REQUIRED", "SET", "UPDATED"]];
        for (const s of list) {
          rows.push([
            s.key,
            s.type,
            s.required ? "yes" : "no",
            s.set ? "yes" : "no",
            day(s.updatedAt),
          ]);
        }
        return ok(table(rows));
      });
    }

    case "set":
    case "rotate": {
      if (!id || !key) return needKey(sub);
      if (extra.length > 0) {
        return usage(
          "secret values are never taken as arguments, so they stay out of shell history. Run the command without the value and type it at the prompt, or pipe it in.",
        );
      }
      return withService(deps, async (client) => {
        const { secrets: list } = await client.secrets(id);
        const declared = list.find((s) => s.key === key);
        if (!declared) {
          const known = list.map((s) => s.key).join(", ") || "none";
          return failure(`${id} does not use a secret named ${key}. Its secrets: ${known}.`);
        }
        let value: string;
        try {
          value = await read(`${key} for ${id}: `);
        } catch {
          return failure("cancelled; nothing was stored.");
        }
        if (value.length === 0) return failure("empty value; nothing was stored.");
        if (sub === "rotate") {
          await client.rotateSecret(id, key, value);
          return ok(`Rotated ${key} for ${id}.\n`);
        }
        const result = await client.setSecret(id, key, value);
        return ok(`${result.status === "created" ? "Stored" : "Replaced"} ${key} for ${id}.\n`);
      });
    }

    case "delete": {
      if (!id || !key) return needKey("delete");
      return withService(deps, async (client) => {
        await client.deleteSecret(id, key);
        return ok(`Deleted ${key} for ${id}.\n`);
      });
    }

    default:
      return usage(
        `unknown secrets command "${sub ?? ""}". Use list, set, rotate, delete, rotate-key or generate-key.`,
      );
  }
}

function expandPath(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) return resolve(homedir(), value.slice(2));
  return resolve(value);
}

export async function settings(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const [sub, id, key, ...values] = argv;
  switch (sub) {
    case "list": {
      if (!id)
        return usage(
          'settings list needs a server id, for example "mcpos settings list filesystem"',
        );
      return withService(deps, async (client) => {
        const { settings: list } = await client.settings(id);
        if (list.length === 0) return ok(`${id} has no settings.\n`);
        const rows = [["KEY", "TYPE", "REQUIRED", "VALUE"]];
        for (const s of list) {
          const shown =
            s.value === null
              ? s.default === null
                ? "-"
                : `${s.default} (default)`
              : s.type === "path-list"
                ? (JSON.parse(s.value) as string[]).join(", ")
                : s.value;
          rows.push([s.key, s.type, s.required ? "yes" : "no", shown]);
        }
        return ok(table(rows));
      });
    }

    case "set": {
      if (!id || !key || values.length === 0) {
        return usage(
          'settings set needs a server id, a key and a value, for example "mcpos settings set sqlite SQLITE_DB_PATH ~/data.db"',
        );
      }
      return withService(deps, async (client) => {
        const { settings: list } = await client.settings(id);
        const setting = list.find((s) => s.key === key);
        if (!setting) {
          const known = list.map((s) => s.key).join(", ") || "none";
          return failure(`${id} has no setting named ${key}. Its settings: ${known}.`);
        }
        if (setting.type === "path-list") {
          await client.setSetting(id, key, values.map(expandPath));
        } else {
          if (values.length > 1) return usage(`${key} takes one value; quote it if it has spaces`);
          const value = values[0] as string;
          await client.setSetting(id, key, setting.type === "path" ? expandPath(value) : value);
        }
        return ok(`Set ${key} for ${id}.\n`);
      });
    }

    case "unset": {
      if (!id || !key) return usage("settings unset needs a server id and a key");
      return withService(deps, async (client) => {
        await client.unsetSetting(id, key);
        return ok(`Cleared ${key} for ${id}.\n`);
      });
    }

    default:
      return usage(`unknown settings command "${sub ?? ""}". Use list, set or unset.`);
  }
}

export async function runs(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const [id] = argv;
  return withService(deps, async (client) => {
    const { runs: list } = await client.runs(id);
    if (list.length === 0) return ok("No runs yet.\n");
    const rows = [["RUN", "SERVER", "STATUS", "STARTED", "EXIT"]];
    for (const r of list) {
      const exit =
        r.signal ?? (r.exitCode === null ? (r.error ? "error" : "-") : String(r.exitCode));
      rows.push([
        String(r.id),
        r.serverId,
        r.status,
        r.startedAt.replace("T", " ").slice(0, 19),
        exit,
      ]);
    }
    return ok(table(rows));
  });
}

export async function logs(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  let parsed: ReturnType<typeof parseOptions>;
  try {
    parsed = parseOptions(argv, ["run", "limit"]);
  } catch (error) {
    return usage((error as Error).message);
  }
  const [id] = parsed.positional;
  const run = parsed.options.get("run");
  const limit = parsed.options.get("limit");
  if (!id && typeof run !== "string") return usage("logs needs a server id or --run <n>");
  return withService(deps, async (client) => {
    const { logs: lines } = await client.logs({
      ...(id ? { serverId: id } : {}),
      ...(typeof run === "string" ? { runId: Number(run) } : {}),
      ...(typeof limit === "string" ? { limit: Number(limit) } : {}),
    });
    if (lines.length === 0) return ok("No log lines yet.\n");
    return ok(
      `${lines.map((l) => `${l.at.replace("T", " ").slice(0, 19)} [${l.stream === "event" ? "mcpos" : l.runId}] ${l.line}`).join("\n")}\n`,
    );
  });
}
