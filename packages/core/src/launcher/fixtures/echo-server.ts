// A stand-in MCP server for launcher tests: echoes stdin lines to stdout,
// reports what it can see of its environment on stderr, then exits.
const token = process.env.DEMO_TOKEN ?? "(none)";
process.stderr.write(`starting with token ${token}\n`);
process.stderr.write(`master key visible: ${process.env.MCPOS_MASTER_KEY ? "yes" : "no"}\n`);
process.stderr.write(`region ${process.env.DEMO_REGION ?? "(none)"}\n`);
process.stderr.write(`args ${JSON.stringify(process.argv.slice(2))}\n`);

const decoder = new TextDecoder();
for await (const chunk of process.stdin) {
  const text = decoder.decode(chunk as Uint8Array);
  for (const line of text.split("\n").filter(Boolean)) {
    if (line === "quit") process.exit(Number(process.env.DEMO_EXIT ?? 0));
    process.stdout.write(`echo:${line}\n`);
  }
}
process.exit(Number(process.env.DEMO_EXIT ?? 0));
