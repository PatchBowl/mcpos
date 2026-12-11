import { hostname } from "node:os";
import { VERSION } from "../constants.ts";
import type { ServiceClient } from "../service/client.ts";
import { createReporter, pumpLines } from "./report.ts";
import { LaunchRefused, prepareLaunch } from "./run.ts";

/** The MCP revision mcpOS asks for; servers answer with the one they speak. */
export const PROTOCOL_VERSION = "2025-11-25";

export interface ProbeTool {
  name: string;
  description?: string;
}

export interface ProbeResult {
  ok: boolean;
  serverId: string;
  runId: number | null;
  server: { name: string; version: string } | null;
  protocolVersion: string | null;
  tools: ProbeTool[];
  /** Milliseconds: to the answer to initialize, to the full tool list, and overall. */
  timings: { initializeMs: number | null; toolsMs: number | null; totalMs: number };
  error: string | null;
  /** The server's last stderr lines, secrets redacted. */
  stderr: string[];
}

export interface ProbeOptions {
  serverId: string;
  client: ServiceClient;
  /** How long to wait for each answer. npx and docker may download first. */
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
}

type Message = { id?: number | string; method?: string; result?: unknown; error?: unknown };

class ProbeError extends Error {}

const STDERR_KEPT = 20;
const MAX_TOOL_PAGES = 20;

/**
 * `mcpos test <id>`: starts a server the way a client would, with its secrets,
 * and runs the MCP handshake (`initialize`, then `tools/list`) over stdio. The
 * run is recorded like any other, and stopping it at the end is not a crash.
 */
export async function probeServer(options: ProbeOptions): Promise<ProbeResult> {
  const { client, serverId } = options;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const began = performance.now();
  const result: ProbeResult = {
    ok: false,
    serverId,
    runId: null,
    server: null,
    protocolVersion: null,
    tools: [],
    timings: { initializeMs: null, toolsMs: null, totalMs: 0 },
    error: null,
    stderr: [],
  };

  let prepared: Awaited<ReturnType<typeof prepareLaunch>>;
  try {
    prepared = await prepareLaunch(client, serverId, options.env ?? process.env);
  } catch (error) {
    if (!(error instanceof LaunchRefused)) throw error;
    result.error = error.message;
    result.timings.totalMs = Math.round(performance.now() - began);
    return result;
  }
  const { plan, redact, command, env } = prepared;
  result.runId = plan.runId;
  const reporter = createReporter(client, plan.runId, redact);

  let child: Bun.Subprocess<"pipe", "pipe", "pipe">;
  try {
    child = Bun.spawn([command, ...plan.args], {
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    await reporter.close();
    const message = `could not start "${plan.command}": ${(error as Error).message}`;
    await client
      .exited(plan.runId, { exitCode: null, signal: null, error: message })
      .catch(() => undefined);
    result.error = message;
    result.timings.totalMs = Math.round(performance.now() - began);
    return result;
  }
  await client.started(plan.runId, child.pid, hostname()).catch(() => undefined);
  reporter.record("event", `test: started ${serverId} (pid ${child.pid})`);

  const stderrPump = pumpLines(child.stderr, (line) => {
    result.stderr.push(redact(line));
    if (result.stderr.length > STDERR_KEPT) result.stderr.shift();
    reporter.record("stderr", line);
  });

  // Answers by request id; a waiter fails when the process exits or time runs out.
  const waiting = new Map<number, (message: Message) => void>();
  let exited = false;
  let failAll: (error: Error) => void = () => {};
  const failure = new Promise<never>((_, reject) => {
    failAll = reject;
  });
  failure.catch(() => undefined);

  const send = (message: Record<string, unknown>) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    child.stdin.flush();
  };

  const stdoutPump = pumpLines(child.stdout, (line) => {
    if (line.trim() === "") return;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      reporter.record(
        "event",
        `test: ignored a stdout line that is not JSON-RPC: ${line.slice(0, 200)}`,
      );
      return;
    }
    if (message.method && message.id !== undefined) {
      // The server asks something of us. Only ping is answered; nothing else was offered.
      if (message.method === "ping") send({ id: message.id, result: {} });
      else
        send({ id: message.id, error: { code: -32601, message: "not supported by mcpos test" } });
      return;
    }
    if (typeof message.id === "number") waiting.get(message.id)?.(message);
  });

  void child.exited.then((code) => {
    exited = true;
    failAll(new ProbeError(`the server exited (code ${code}) before the handshake finished`));
  });

  let nextId = 1;
  const request = async (method: string, params: Record<string, unknown>) => {
    const id = nextId++;
    const answer = new Promise<Message>((resolve) => waiting.set(id, resolve));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new ProbeError(`no answer to ${method} within ${Math.round(timeoutMs / 1000)}s`)),
        timeoutMs,
      );
    });
    send({ id, method, params });
    try {
      const message = await Promise.race([answer, timeout, failure]);
      if (message.error) {
        const text =
          (message.error as { message?: string }).message ?? JSON.stringify(message.error);
        throw new ProbeError(`${method} failed: ${text}`);
      }
      return (message.result ?? {}) as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
      waiting.delete(id);
    }
  };

  try {
    const init = await request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "mcpos", version: VERSION },
    });
    result.timings.initializeMs = Math.round(performance.now() - began);
    const info = init.serverInfo as { name?: unknown; version?: unknown } | undefined;
    result.server = {
      name: typeof info?.name === "string" ? info.name : "(unnamed)",
      version: typeof info?.version === "string" ? info.version : "(no version)",
    };
    result.protocolVersion = typeof init.protocolVersion === "string" ? init.protocolVersion : null;
    send({ method: "notifications/initialized" });
    reporter.record("event", `test: initialize answered in ${result.timings.initializeMs}ms`);

    const capabilities = (init.capabilities ?? {}) as Record<string, unknown>;
    if (capabilities.tools !== undefined) {
      let cursor: string | undefined;
      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const listed = await request("tools/list", cursor ? { cursor } : {});
        for (const tool of (listed.tools ?? []) as { name?: unknown; description?: unknown }[]) {
          if (typeof tool.name !== "string") continue;
          result.tools.push({
            name: tool.name,
            ...(typeof tool.description === "string" ? { description: tool.description } : {}),
          });
        }
        cursor = typeof listed.nextCursor === "string" ? listed.nextCursor : undefined;
        if (!cursor) break;
      }
    }
    result.timings.toolsMs = Math.round(performance.now() - began);
    reporter.record("event", `test: ${result.tools.length} tool(s) listed`);
    result.ok = true;
  } catch (error) {
    if (!(error instanceof ProbeError)) throw error;
    result.error = error.message;
    reporter.record("event", `test: ${error.message}`);
  }

  // Stop the server: closing stdin is the polite way for stdio servers, then a signal.
  let stopped = false;
  if (!exited) {
    stopped = true;
    try {
      child.stdin.end();
    } catch {
      // Already closed.
    }
    const quit = await Promise.race([
      child.exited.then(() => true),
      new Promise<false>((done) => setTimeout(() => done(false), 3000)),
    ]);
    if (!quit) {
      child.kill("SIGTERM");
      const ended = await Promise.race([
        child.exited.then(() => true),
        new Promise<false>((done) => setTimeout(() => done(false), 3000)),
      ]);
      if (!ended) child.kill("SIGKILL");
    }
  }
  const exitCode = await child.exited;
  await Promise.all([stderrPump, stdoutPump]);
  const signal = child.signalCode ? String(child.signalCode) : null;
  reporter.record(
    "event",
    stopped ? "test: mcpOS stopped the server" : `exited with code ${exitCode}`,
  );
  await reporter.close();
  await client
    .exited(plan.runId, {
      exitCode: signal ? null : exitCode,
      signal,
      // A passing test that mcpOS ended is a clean stop; a failing one is recorded as such.
      stopped,
      ...(result.ok ? {} : { error: result.error ?? "the handshake failed" }),
    })
    .catch(() => undefined);
  result.timings.totalMs = Math.round(performance.now() - began);
  return result;
}
