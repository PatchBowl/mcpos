export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export const ok = (stdout: string): CliResult => ({ code: 0, stdout, stderr: "" });
export const usage = (message: string): CliResult => ({
  code: 2,
  stdout: "",
  stderr: `mcpos: ${message}\n`,
});
export const failure = (message: string): CliResult => ({
  code: 1,
  stdout: "",
  stderr: `mcpos: ${message}\n`,
});

/** Splits `--flag value` and `--flag=value` options from positional arguments. */
export function parseOptions(argv: readonly string[], valued: readonly string[]) {
  const positional: string[] = [];
  const options = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split("=", 2) as [string, string | undefined];
    if (valued.includes(name)) {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new Error(`--${name} needs a value`);
      options.set(name, value);
    } else {
      options.set(name, true);
    }
  }
  return { positional, options };
}

export function pad(text: string, width: number): string {
  return text.length >= width ? `${text} ` : text.padEnd(width);
}
