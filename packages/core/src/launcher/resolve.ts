import { readdirSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * Desktop apps on macOS start with launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin),
 * so a client that runs `mcpos run` passes on a PATH without Homebrew, nvm or
 * Volta, and `npx` is not found even though it works in a terminal. These are
 * the usual places runtimes are installed; they are searched after the PATH.
 */
export function fallbackDirs(home: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "win32") return [];
  const dirs = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".local", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".cargo", "bin"),
    "/snap/bin",
  ];
  // nvm keeps one folder per Node version; prefer the newest.
  try {
    const versions = readdirSync(join(home, ".nvm", "versions", "node"))
      .filter((v) => /^v\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => {
        const pa = a.slice(1).split(".").map(Number);
        const pb = b.slice(1).split(".").map(Number);
        return (
          (pb[0] ?? 0) - (pa[0] ?? 0) || (pb[1] ?? 0) - (pa[1] ?? 0) || (pb[2] ?? 0) - (pa[2] ?? 0)
        );
      });
    if (versions[0]) dirs.push(join(home, ".nvm", "versions", "node", versions[0], "bin"));
  } catch {
    // No nvm.
  }
  return dirs;
}

export interface Resolved {
  /** The full path to start. */
  path: string;
  /** Where it was found: on the PATH, or in one of the fallback folders. */
  via: "path" | "fallback";
  /** The PATH to give the child: a fallback folder goes first, since npx needs node beside it. */
  childPath: string;
}

/** Finds a command on the PATH, then in the usual install folders. Undefined when not found. */
export function resolveCommand(
  command: string,
  env: Record<string, string | undefined>,
  options: { home?: string; platform?: NodeJS.Platform } = {},
): Resolved | undefined {
  const pathVar = env.PATH ?? env.Path ?? "";
  const onPath = Bun.which(command, { PATH: pathVar });
  if (onPath) return { path: onPath, via: "path", childPath: pathVar };
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? "";
  const known = new Set(pathVar.split(delimiter));
  for (const dir of fallbackDirs(home, options.platform)) {
    if (known.has(dir)) continue;
    const found = Bun.which(command, { PATH: dir });
    if (found) {
      return {
        path: found,
        via: "fallback",
        childPath: [dir, pathVar].filter(Boolean).join(delimiter),
      };
    }
  }
  return undefined;
}

export const RUNTIME_HINTS: Record<string, string> = {
  npx: "Install Node.js (https://nodejs.org), which provides npx.",
  node: "Install Node.js (https://nodejs.org).",
  uvx: "Install uv (https://docs.astral.sh/uv/), which provides uvx.",
  docker: "Install Docker and make sure it is running.",
};
