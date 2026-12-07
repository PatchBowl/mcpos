import { posix, win32 } from "node:path";

export interface PathEnv {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
}

function currentEnv(): PathEnv {
  return {
    platform: process.platform,
    home: process.env.HOME ?? process.env.USERPROFILE ?? "",
    env: process.env,
  };
}

/**
 * Where mcpOS keeps its state: the SQLite file, the API token, backups and logs.
 *
 * `MCPOS_DATA_DIR` wins everywhere (Docker, tests, portable installs).
 * Otherwise the platform's usual per-user data location:
 * - macOS: ~/Library/Application Support/mcpOS
 * - Windows: %APPDATA%\mcpOS
 * - Linux and others: $XDG_DATA_HOME/mcpos, or ~/.local/share/mcpos
 */
export function dataDir(input: PathEnv = currentEnv()): string {
  const { platform, home, env } = input;
  const override = env.MCPOS_DATA_DIR?.trim();
  if (override) return override;

  if (platform === "darwin") {
    return posix.join(home, "Library", "Application Support", "mcpOS");
  }
  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || win32.join(home, "AppData", "Roaming");
    return win32.join(appData, "mcpOS");
  }
  const xdg = env.XDG_DATA_HOME?.trim();
  return posix.join(xdg || posix.join(home, ".local", "share"), "mcpos");
}
