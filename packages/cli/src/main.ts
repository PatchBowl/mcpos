import { PRODUCT_NAME, VERSION } from "@mcpos/core";

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export const HELP = `${PRODUCT_NAME} ${VERSION}: every MCP server, set up once.

Usage:
  mcpos <command> [options]

Commands:
  help        Show this help
  version     Print the version

Options:
  -h, --help     Show this help
  -v, --version  Print the version

More commands arrive with each milestone: catalog, secrets, run, sync, doctor, ui.
`;

/** Pure entry point: takes argv without the runtime and script, returns what to print. */
export function run(argv: readonly string[]): CliResult {
  const [command] = argv;

  if (command === undefined || command === "help" || command === "-h" || command === "--help") {
    return { code: 0, stdout: HELP, stderr: "" };
  }
  if (command === "version" || command === "-v" || command === "--version") {
    return { code: 0, stdout: `${VERSION}\n`, stderr: "" };
  }
  return {
    code: 2,
    stdout: "",
    stderr: `mcpos: unknown command "${command}". Run "mcpos help" for the list.\n`,
  };
}
