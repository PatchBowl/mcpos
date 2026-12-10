import type { ServiceClient } from "../service/client.ts";
import type { LogLine } from "../store/runs.ts";

/**
 * Batches a run's log lines to the service. Reporting is best effort once a
 * server runs: losing mcpOS must not take the server down with it.
 */
export function createReporter(
  client: ServiceClient,
  runId: number,
  redact: (line: string) => string,
  flushMs = 500,
) {
  const queue: LogLine[] = [];
  let sending = Promise.resolve();
  const flush = () => {
    if (queue.length === 0) return sending;
    const batch = queue.splice(0, queue.length);
    sending = sending.then(() => client.log(runId, batch).catch(() => undefined));
    return sending;
  };
  const record = (stream: LogLine["stream"], line: string) => {
    queue.push({ stream, line: redact(line), at: new Date().toISOString() });
    if (queue.length >= 50) void flush();
  };
  const timer = setInterval(() => void flush(), flushMs);
  return {
    record,
    flush,
    /** Sends what is left and stops the timer. */
    close: async () => {
      clearInterval(timer);
      await flush();
    },
  };
}

/**
 * Reads a child's stderr line by line, calling `onLine` with each one (not yet
 * redacted). Resolves when the stream ends.
 */
export async function pumpLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    let newline = pending.indexOf("\n");
    while (newline >= 0) {
      onLine(pending.slice(0, newline).replace(/\r$/, ""));
      pending = pending.slice(newline + 1);
      newline = pending.indexOf("\n");
    }
  }
  pending += decoder.decode();
  if (pending.length > 0) onLine(pending.replace(/\r$/, ""));
}
