import { connect, withService } from "./commands.ts";
import type { CliDeps } from "./main.ts";
import { type CliResult, ok, parseOptions, usage } from "./result.ts";

/** Opens a URL in the default browser without going through a shell. */
export async function openInBrowser(url: string): Promise<void> {
  const argv =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  const child = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  if ((await child.exited) !== 0) throw new Error(`${argv[0]} could not open the browser`);
}

/**
 * `mcpos ui`: opens the web UI signed in. The link carries a one-time code in
 * its fragment (never sent to the server, so never logged); the page trades
 * it for the API token and keeps that only for the tab's session.
 */
export async function ui(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  let open = true;
  try {
    const parsed = parseOptions(argv, []);
    if (parsed.positional.length > 0) return usage("ui takes no arguments");
    open = !parsed.options.has("no-open");
  } catch (error) {
    return usage((error as Error).message);
  }

  return withService(deps, async () => {
    const client = await connect(deps);
    await client.health();
    const { code } = await client.uiCode();
    const base = `${client.baseUrl}/`;
    const link = `${base}#code=${code}`;
    if (!open) {
      return ok(`Open this link within two minutes (it works once):\n${link}\n`);
    }
    try {
      await (deps.openUrl ?? openInBrowser)(link);
    } catch {
      return ok(
        `Could not open a browser. Open this link within two minutes (it works once):\n${link}\n`,
      );
    }
    return ok(`Opened mcpOS at ${base}\n`);
  });
}
