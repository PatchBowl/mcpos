import { type ServiceClient, ServiceError } from "../service/client.ts";
import type { LogLine } from "../store/runs.ts";
import { childEnv, makeRedactor } from "./plan.ts";

const RUNTIME_HINTS: Record<string, string> = {
  npx: "Install Node.js (https://nodejs.org), which provides npx.",
  node: "Install Node.js (https://nodejs.org).",
  uvx: "Install uv (https://docs.astral.sh/uv/), which provides uvx.",
  docker: "Install Docker and make sure it is running.",
};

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
 * `mcpos run <id>`: what an AI client starts in place of the server itself.
 * Asks the service for the plan, starts the pinned server with its secrets in
 * the environment, passes stdio straight through, and reports start, exit and
 * stderr. Fails closed: no service, no secrets, no start.
 */
export async function runServer(options: RunOptions): Promise<number> {
  const { client, serverId } = options;
  const writeStderr = options.writeStderr ?? ((text) => process.stderr.write(text));

  let plan: Awaited<ReturnType<ServiceClient["launch"]>>;
  try {
    plan = await client.launch(serverId);
  } catch (error) {
    if (error instanceof ServiceError) throw new LaunchRefused(error.message);
    throw error;
  }
  const { runId } = plan;
  const redact = makeRedactor(Object.values(plan.env));

  const queue: LogLine[] = [];
  let sending = Promise.resolve();
  const flush = () => {
    if (queue.length === 0) return sending;
    const batch = queue.splice(0, queue.length);
    // Reporting is best effort once the server runs: losing mcpOS must not kill it.
    sending = sending.then(() => client.log(runId, batch).catch(() => undefined));
    return sending;
  };
  const record = (stream: LogLine["stream"], line: string) => {
    queue.push({ stream, line: redact(line), at: new Date().toISOString() });
    if (queue.length >= 50) void flush();
  };

  let child: ReturnType<typeof Bun.spawn>;
  try {
    child = Bun.spawn([plan.command, ...plan.args], {
      env: childEnv(options.env ?? process.env, plan.env),
      stdin: options.stdin ?? "inherit",
      stdout: options.stdout ?? "inherit",
      stderr: "pipe",
    });
  } catch (error) {
    const hint = RUNTIME_HINTS[plan.command] ?? "";
    const message =
      `could not start "${plan.command}": ${(error as Error).message}. ${hint}`.trim();
    await client
      .exited(runId, { exitCode: null, signal: null, error: message })
      .catch(() => undefined);
    throw new LaunchRefused(message);
  }
  options.onSpawn?.(child);

  await client.started(runId, child.pid).catch(() => undefined);
  record("event", `started ${serverId} (pid ${child.pid})`);

  const timer = setInterval(() => void flush(), options.flushMs ?? 500);
  const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
  const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => {
    const handler = forward(signal);
    process.on(signal, handler);
    return [signal, handler] as const;
  });

  const pump = (async () => {
    const decoder = new TextDecoder();
    let pending = "";
    const stream = child.stderr as ReadableStream<Uint8Array>;
    for await (const chunk of stream) {
      pending += decoder.decode(chunk, { stream: true });
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        const line = pending.slice(0, newline).replace(/\r$/, "");
        pending = pending.slice(newline + 1);
        writeStderr(`${redact(line)}\n`);
        record("stderr", line);
        newline = pending.indexOf("\n");
      }
    }
    pending += decoder.decode();
    if (pending.length > 0) {
      writeStderr(`${redact(pending)}\n`);
      record("stderr", pending);
    }
  })();

  const exitCode = await child.exited;
  await pump;
  clearInterval(timer);
  for (const [signal, handler] of handlers) process.off(signal, handler);

  const signal = child.signalCode ? String(child.signalCode) : null;
  record("event", signal ? `stopped by ${signal}` : `exited with code ${exitCode}`);
  await flush();
  await client.exited(runId, { exitCode: signal ? null : exitCode, signal }).catch(() => undefined);
  return signal ? 1 : exitCode;
}
