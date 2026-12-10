// A stand-in MCP server for `mcpos test`: speaks newline-delimited JSON-RPC on
// stdio. DEMO_MODE picks the behaviour: ok (default), silent, crash, noisy,
// error, notools.
const mode = process.env.DEMO_MODE ?? "ok";
const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);

process.stderr.write(`mcp fixture starting in mode ${mode}, token ${process.env.DEMO_TOKEN}\n`);
if (mode === "noisy") process.stdout.write("Welcome! This line is not JSON.\n");

const TOOLS = [
  { name: "get_time", description: "Current time in a time zone.\nMore detail here." },
  { name: "convert_time", description: "Convert between zones." },
  { name: "no_description" },
];

function handle(message: { id?: number; method?: string; params?: Record<string, unknown> }) {
  if (message.id === undefined) return; // notifications
  if (mode === "silent") return;
  if (mode === "crash") {
    process.stderr.write("fatal: cannot reach upstream API\n");
    process.exit(2);
  }
  if (mode === "error") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32603, message: "upstream refused the token" },
    });
    return;
  }
  if (message.method === "initialize") {
    // Ask the client something first, as some servers do.
    send({ jsonrpc: "2.0", id: "srv-1", method: "ping" });
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion,
        capabilities: mode === "notools" ? {} : { tools: {} },
        serverInfo: { name: "fixture-server", version: "1.2.3" },
      },
    });
    return;
  }
  if (message.method === "tools/list") {
    // Two pages, to exercise the cursor.
    const second = message.params?.cursor === "page-2";
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: second
        ? { tools: TOOLS.slice(2) }
        : { tools: TOOLS.slice(0, 2), nextCursor: "page-2" },
    });
    return;
  }
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "unknown method" } });
}

const decoder = new TextDecoder();
let pending = "";
for await (const chunk of process.stdin) {
  pending += decoder.decode(chunk as Uint8Array, { stream: true });
  let newline = pending.indexOf("\n");
  while (newline >= 0) {
    const line = pending.slice(0, newline);
    pending = pending.slice(newline + 1);
    if (line.trim()) handle(JSON.parse(line));
    newline = pending.indexOf("\n");
  }
}
// stdin closed: a well-behaved stdio server exits cleanly.
process.exit(0);
