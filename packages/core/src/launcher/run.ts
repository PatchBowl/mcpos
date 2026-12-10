import { hostname } from "node:os";
import { type ServiceClient, ServiceError } from "../service/client.ts";
import { childEnv, makeRedactor } from "./plan.ts";
import { createReporter, pumpLines } from "./report.ts";
import { RUNTIME_HINTS, resolveCommand } from "./resolve.ts";

export class LaunchRefused extends Error {}

type Stdio = "inherit" | "pipe" | "ignore";

export interface RunOptions {
  serverId: string;
  client: ServiceClient;
  /** The launcher's environment; mcpOS's own variables are removed before the server sees it. */
  env?: Record<string, string | undefined>;
  /** Where the server's stderr goes after redaction. Clients show it in their logs. */
  writeStderr?: (text: string) => void;
  /** Tests pipe these; a real client talks to the server over the launcher's stdio. */
  stdin?: Stdio;
  stdout?: Stdio;
  flushMs?: number;
  /** Called with the child process once it has started (tests use it to talk to it). */
  onSpawn?: (child: ReturnType<typeof Bun.spawn>) => void;
}

/**
 * Plans with the service, then finds the command on the PATH or in the usual
 * install folders. Shared by `mcpos run` and `mcpos test`.
 */
export async function prepareLaunch(
  client: ServiceClient,
  serverId: string,
  baseEnv: Record<string, string | undefined>,
) {
  let plan: Awaited<ReturnType<ServiceClient["launch"]>>;
  try {
    plan = await client.launch(serverId);
  } catch (error) {
    if (error instanceof ServiceError) throw new LaunchRefused(error.message);
    throw error;
  }
  const redact = makeRedactor(Object.values(plan.env));
  const resolved = resolveCommand(plan.command, baseEnv);
  if (!resolved) {
    const message =
      `could not find "${plan.command}" on the PATH or in the usual install folders. ${RUNTIME_HINTS[plan.command] ?? ""}`.trim();
    await client
      .exited(plan.runId, { exitCode: null, signal: null, error: message })
      .catch(() => undefined);
    throw new LaunchRefused(message);
  }
  const env = childEnv({ ...baseEnv, PATH: resolved.childPath }, plan.env);
  return { plan, redact, command: resolved.path, env };
}

/**
 * `mcpos run <id>`: what an AI client starts in place of the server itself.
 * Asks the service for the plan, starts the pinned server with its secrets in
 * the environment, passes stdio straight through, and reports start, exit and
 * stderr. Fails closed: no service, no secrets, no start.
 */
export async function runServer(options: RunOptions): Promise<number> {
  const { client, serverId } = options;
  const writeStderr = options.writeStderr ?? ((text) => process.stderr.write(text));
  const { plan, redact, command, env } = await prepareLaunch(
    client,
    serverId,
    options.env ?? process.env,
  );
  const { runId } = plan;
  const reporter = createReporter(client, runId, redact, options.flushMs);

  let child: ReturnType<typeof Bun.spawn>;
  try {
    child = Bun.spawn([command, ...plan.args], {
      env,
      stdin: options.stdin ?? "inherit",
      stdout: options.stdout ?? "inherit",
      stderr: "pipe",
    });
  } catch (error) {
    await reporter.close();
    const hint = RUNTIME_HINTS[plan.command] ?? "";
    const message =
      `could not start "${plan.command}": ${(error as Error).message}. ${hint}`.trim();
    await client
      .exited(runId, { exitCode: null, signal: null, error: message })
      .catch(() => undefined);
    throw new LaunchRefused(message);
  }
  options.onSpawn?.(child);

  await client.started(runId, child.pid, hostname()).catch(() => undefined);
  reporter.record("event", `started ${serverId} (pid ${child.pid})`);

  // A client stops a server by signalling the launcher; pass it on, and
  // remember it, so an asked-for stop is not counted as a crash.
  let forwarded = false;
  const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => {
    const handler = () => {
      forwarded = true;
      child.kill(signal);
    };
    process.on(signal, handler);
    return [signal, handler] as const;
  });

  const pump = pumpLines(child.stderr as ReadableStream<Uint8Array>, (line) => {
    writeStderr(`${redact(line)}\n`);
    reporter.record("stderr", line);
  });

  const exitCode = await child.exited;
  await pump;
  for (const [signal, handler] of handlers) process.off(signal, handler);

  const signal = child.signalCode ? String(child.signalCode) : null;
  reporter.record(
    "event",
    signal
      ? `stopped by ${signal}${forwarded ? " (asked by the client)" : ""}`
      : `exited with code ${exitCode}`,
  );
  await reporter.close();
  await client
    .exited(runId, { exitCode: signal ? null : exitCode, signal, stopped: forwarded })
    .catch(() => undefined);
  return signal ? 1 : exitCode;
}
