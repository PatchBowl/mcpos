import { join } from "node:path";
import {
  type Check,
  ClientManager,
  DB_FILE,
  formatDuration,
  LaunchRefused,
  loadCatalog,
  openStore,
  probeServer,
  runDoctor,
  type ServerHealth,
  ServiceError,
  ServiceUnavailableError,
} from "@mcpos/core";
import { connect, withService } from "./commands.ts";
import type { CliDeps } from "./main.ts";
import { type CliResult, failure, ok, parseOptions, table, usage } from "./result.ts";

const when = (iso: string | null) => (iso ? iso.replace("T", " ").slice(0, 19) : "-");

function exitText(h: ServerHealth): string {
  if (h.state === "running" || h.state === "never") return "-";
  if (h.signal) return h.signal;
  if (h.exitCode !== null) return String(h.exitCode);
  return h.error ? "error" : "-";
}

function parse(argv: readonly string[], valued: readonly string[]) {
  try {
    return parseOptions(argv, valued);
  } catch (error) {
    return usage((error as Error).message);
  }
}

/** `mcpos status [<id>]`: which servers run, which crashed and why. */
export async function status(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const parsed = parse(argv, []);
  if ("code" in parsed) return parsed;
  const [id, ...extra] = parsed.positional;
  if (extra.length > 0) return usage("status takes at most one server id");
  const json = parsed.options.has("json");

  return withService(deps, async (client) => {
    const { servers } = await client.status(id);
    if (json) return ok(`${JSON.stringify(id ? servers[0] : servers, null, 2)}\n`);

    if (!id) {
      if (servers.length === 0) {
        return ok('Nothing installed or run yet. Add a server with "mcpos install <id>".\n');
      }
      const rows = [["SERVER", "STATE", "UPTIME", "LAST START", "EXIT", "CRASHES 24H/ALL"]];
      for (const h of servers) {
        rows.push([
          h.serverId,
          h.state === "running" && h.active > 1 ? `running x${h.active}` : h.state,
          h.uptimeMs !== null ? formatDuration(h.uptimeMs) : "-",
          when(h.lastStartedAt),
          exitText(h),
          `${h.crashes24h}/${h.crashes}`,
        ]);
      }
      return ok(table(rows));
    }

    const h = servers[0] as ServerHealth;
    const lines = [`${h.serverId}: ${h.state}${h.installed ? "" : " (not installed)"}`];
    if (h.lastStartedAt) {
      const lasted =
        h.uptimeMs !== null
          ? `up ${formatDuration(h.uptimeMs)}`
          : h.lastRunMs !== null
            ? `lasted ${formatDuration(h.lastRunMs)}`
            : "";
      lines.push(`  Last start:   ${when(h.lastStartedAt)}${lasted ? ` (${lasted})` : ""}`);
    }
    if (h.pid !== null)
      lines.push(`  Process:      ${h.pid}${h.active > 1 ? ` (${h.active} running)` : ""}`);
    if (h.state === "stopped" || h.state === "crashed") {
      lines.push(
        `  Exit:         ${h.signal ? `signal ${h.signal}` : h.exitCode !== null ? `code ${h.exitCode}` : "-"}`,
      );
    }
    if (h.error) lines.push(`  Error:        ${h.error}`);
    lines.push(
      `  Crashes:      ${h.crashes24h} in the last 24 hours, ${h.crashes} in all (${h.runs} run${h.runs === 1 ? "" : "s"})`,
    );
    if (h.lastStderr) lines.push(`  Last stderr:  ${h.lastStderr}`);
    const { logs } = await client.logs({ serverId: h.serverId, limit: 10 });
    if (logs.length > 0) {
      lines.push("", `Recent log lines ("mcpos logs ${h.serverId}" shows more):`);
      for (const l of logs) {
        lines.push(`  ${when(l.at)} ${l.stream === "event" ? "[mcpos]" : "[stderr]"} ${l.line}`);
      }
    }
    return ok(`${lines.join("\n")}\n`);
  });
}

/** `mcpos test <id>`: start a server and run the MCP handshake against it. */
export async function testCommand(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const parsed = parse(argv, ["timeout"]);
  if ("code" in parsed) return parsed;
  const [id, ...extra] = parsed.positional;
  if (!id || extra.length > 0)
    return usage('test takes one server id, for example "mcpos test time"');
  const json = parsed.options.has("json");
  let timeoutMs = 60_000;
  const raw = parsed.options.get("timeout");
  if (typeof raw === "string") {
    const seconds = Number(raw);
    if (!Number.isFinite(seconds) || seconds <= 0)
      return usage("--timeout takes a number of seconds");
    timeoutMs = Math.round(seconds * 1000);
  }

  let result: Awaited<ReturnType<typeof probeServer>>;
  try {
    const client = await connect(deps);
    await client.health();
    result = await probeServer({ client, serverId: id, timeoutMs });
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

  if (json)
    return { code: result.ok ? 0 : 1, stdout: `${JSON.stringify(result, null, 2)}\n`, stderr: "" };

  if (!result.ok) {
    const tail =
      result.stderr.length > 0
        ? `\nLast lines it wrote to stderr:\n${result.stderr.map((l) => `  ${l}`).join("\n")}`
        : "";
    return failure(`${id} failed the test: ${result.error}${tail}`);
  }

  const { server, tools, timings } = result;
  const lines = [
    `${id} passed: ${server?.name} ${server?.version}${result.protocolVersion ? `, MCP ${result.protocolVersion}` : ""}`,
    `  initialize answered in ${timings.initializeMs}ms; ${tools.length} tool${tools.length === 1 ? "" : "s"} listed by ${timings.toolsMs}ms (${(timings.totalMs / 1000).toFixed(1)}s in all)`,
  ];
  if (tools.length > 0) {
    const width = Math.min(Math.max(...tools.map((t) => t.name.length)) + 2, 40);
    lines.push("", "Tools:");
    for (const tool of tools) {
      const about = (tool.description ?? "").split("\n")[0]?.trim() ?? "";
      const short = about.length > 80 ? `${about.slice(0, 77)}...` : about;
      lines.push(`  ${tool.name.padEnd(width)}${short}`.trimEnd());
    }
  }
  return ok(`${lines.join("\n")}\n`);
}

const MARK: Record<Check["status"], string> = { ok: "ok", warn: "warn", fail: "FAIL" };

/** `mcpos doctor`: what keeps servers from starting, and what changed behind mcpOS's back. */
export async function doctor(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  const parsed = parse(argv, []);
  if ("code" in parsed) return parsed;
  if (parsed.positional.length > 0) return usage("doctor takes no arguments");
  const json = parsed.options.has("json");

  const catalog = await loadCatalog(deps.dataDir);
  const store = openStore(join(deps.dataDir, DB_FILE));
  let checks: Check[];
  try {
    const manager = new ClientManager({
      store,
      dataDir: deps.dataDir,
      entries: () => catalog.entries,
      ...(deps.pathEnv ? { pathEnv: deps.pathEnv } : {}),
      ...(deps.launcher ? { command: deps.launcher } : {}),
    });
    checks = await runDoctor({
      dataDir: deps.dataDir,
      store,
      manager,
      entries: catalog.entries,
      catalogWarning: catalog.warning,
      ...(deps.pathEnv ? { env: deps.pathEnv.env, platform: deps.pathEnv.platform } : {}),
      service: async () => {
        try {
          const health = await (await connect(deps)).health();
          return { running: true, version: health.version, keySource: health.keySource };
        } catch (error) {
          if (error instanceof ServiceUnavailableError || error instanceof ServiceError) {
            return { running: false };
          }
          throw error;
        }
      },
    });
  } finally {
    store.close();
  }

  const failed = checks.filter((c) => c.status === "fail").length;
  const warned = checks.filter((c) => c.status === "warn").length;
  if (json)
    return { code: failed > 0 ? 1 : 0, stdout: `${JSON.stringify(checks, null, 2)}\n`, stderr: "" };

  const width = Math.max(...checks.map((c) => c.title.length)) + 2;
  const lines: string[] = [];
  for (const c of checks) {
    lines.push(`${MARK[c.status].padEnd(6)}${c.title.padEnd(width)}${c.detail}`);
    if (c.fix && c.status !== "ok") {
      const [first, ...rest] = c.fix.split("\n");
      lines.push(`${" ".repeat(6 + width)}fix: ${first}`);
      for (const more of rest) lines.push(`${" ".repeat(6 + width)}     ${more}`);
    }
  }
  lines.push(
    "",
    failed === 0 && warned === 0
      ? "Everything looks right."
      : [
          failed > 0 ? `${failed} problem${failed === 1 ? "" : "s"}` : "",
          warned > 0 ? `${warned} warning${warned === 1 ? "" : "s"}` : "",
        ]
          .filter(Boolean)
          .join(", ")
          .concat("."),
  );
  return { code: failed > 0 ? 1 : 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
}
