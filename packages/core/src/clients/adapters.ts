import { posix, win32 } from "node:path";
import type { PathEnv } from "../paths.ts";

export const CLIENT_IDS = [
  "claude-desktop",
  "claude-code",
  "cursor",
  "cline",
  "windsurf",
  "zed",
  "vscode",
] as const;

export type ClientId = (typeof CLIENT_IDS)[number];

/** What a client config entry starts: the mcpOS launcher, never the server itself. */
export interface Launch {
  command: string;
  args: string[];
  /** Only mcpOS's own variables (a custom data dir or port). Never a secret. */
  env?: Record<string, string>;
}

export interface EntryShape {
  /** Keys mcpOS owns in its entries; a sync puts these back if they drift. */
  managed: Record<string, unknown>;
  /** Written when the entry is created, then left to the user and the client. */
  initial?: Record<string, unknown>;
}

export interface ClientAdapter {
  id: ClientId;
  name: string;
  /** Where the object of servers sits in the config file. */
  serversPath: readonly string[];
  /** Config files in order of preference: the first that exists is used, else the first. */
  configPaths(env: PathEnv): string[];
  /** Files or folders whose presence means the client is installed. */
  markers(env: PathEnv): string[];
  entry(launch: Launch): EntryShape;
}

function pathFor(env: PathEnv) {
  return env.platform === "win32" ? win32 : posix;
}

function appData(env: PathEnv): string {
  return env.env.APPDATA?.trim() || win32.join(env.home, "AppData", "Roaming");
}

function xdgConfig(env: PathEnv): string {
  return env.env.XDG_CONFIG_HOME?.trim() || posix.join(env.home, ".config");
}

/** The per-user folder desktop apps keep their settings in. */
function appSupport(env: PathEnv): string {
  if (env.platform === "darwin") return posix.join(env.home, "Library", "Application Support");
  if (env.platform === "win32") return appData(env);
  return xdgConfig(env);
}

/** The folder holding settings.json and globalStorage for VS Code. */
function vscodeUser(env: PathEnv): string {
  return pathFor(env).join(appSupport(env), "Code", "User");
}

const plain = (launch: Launch): Record<string, unknown> => ({
  command: launch.command,
  args: launch.args,
  ...(launch.env && Object.keys(launch.env).length > 0 ? { env: launch.env } : {}),
});

const stdio = (launch: Launch): Record<string, unknown> => ({ type: "stdio", ...plain(launch) });

const claudeDesktop: ClientAdapter = {
  id: "claude-desktop",
  name: "Claude Desktop",
  serversPath: ["mcpServers"],
  configPaths: (env) => [
    pathFor(env).join(appSupport(env), "Claude", "claude_desktop_config.json"),
  ],
  markers: (env) => [pathFor(env).join(appSupport(env), "Claude")],
  entry: (launch) => ({ managed: plain(launch) }),
};

const claudeCode: ClientAdapter = {
  id: "claude-code",
  name: "Claude Code",
  serversPath: ["mcpServers"],
  configPaths: (env) => {
    const p = pathFor(env);
    const dir = env.env.CLAUDE_CONFIG_DIR?.trim();
    return [dir ? p.join(dir, ".claude.json") : p.join(env.home, ".claude.json")];
  },
  markers: (env) => {
    const p = pathFor(env);
    const dir = env.env.CLAUDE_CONFIG_DIR?.trim();
    return dir
      ? [p.join(dir, ".claude.json"), dir]
      : [p.join(env.home, ".claude.json"), p.join(env.home, ".claude")];
  },
  entry: (launch) => ({ managed: stdio(launch) }),
};

const cursor: ClientAdapter = {
  id: "cursor",
  name: "Cursor",
  serversPath: ["mcpServers"],
  configPaths: (env) => [pathFor(env).join(env.home, ".cursor", "mcp.json")],
  markers: (env) => [pathFor(env).join(env.home, ".cursor")],
  entry: (launch) => ({ managed: plain(launch) }),
};

const clineExtension = (env: PathEnv) =>
  pathFor(env).join(vscodeUser(env), "globalStorage", "saoudrizwan.claude-dev");

const clineData = (env: PathEnv) =>
  env.env.CLINE_DATA_DIR?.trim() || pathFor(env).join(env.home, ".cline", "data");

const cline: ClientAdapter = {
  id: "cline",
  name: "Cline",
  serversPath: ["mcpServers"],
  configPaths: (env) => {
    const p = pathFor(env);
    const override = env.env.CLINE_MCP_SETTINGS_PATH?.trim();
    return [
      ...(override ? [override] : []),
      p.join(clineExtension(env), "settings", "cline_mcp_settings.json"),
      p.join(clineData(env), "settings", "cline_mcp_settings.json"),
    ];
  },
  markers: (env) => [clineExtension(env), clineData(env)],
  entry: (launch) => ({ managed: plain(launch) }),
};

/** Windsurf became Devin Desktop in 2026; older builds keep the file under ~/.codeium. */
const devinDir = (env: PathEnv) =>
  env.platform === "win32"
    ? win32.join(appData(env), "devin")
    : posix.join(xdgConfig(env), "devin");

const windsurfDir = (env: PathEnv) => pathFor(env).join(env.home, ".codeium", "windsurf");

const windsurf: ClientAdapter = {
  id: "windsurf",
  name: "Windsurf",
  serversPath: ["mcpServers"],
  configPaths: (env) => [
    pathFor(env).join(devinDir(env), "mcp_config.json"),
    pathFor(env).join(windsurfDir(env), "mcp_config.json"),
  ],
  markers: (env) => [devinDir(env), windsurfDir(env)],
  entry: (launch) => ({ managed: plain(launch) }),
};

const zedDir = (env: PathEnv) =>
  env.platform === "win32" ? win32.join(appData(env), "Zed") : posix.join(xdgConfig(env), "zed");

const zed: ClientAdapter = {
  id: "zed",
  name: "Zed",
  serversPath: ["context_servers"],
  configPaths: (env) => [pathFor(env).join(zedDir(env), "settings.json")],
  markers: (env) => [zedDir(env)],
  entry: (launch) => ({ managed: plain(launch) }),
};

/** VS Code's Copilot agent reads user servers from ~/.copilot/mcp-config.json. */
const copilotHome = (env: PathEnv) =>
  env.env.COPILOT_HOME?.trim() || pathFor(env).join(env.home, ".copilot");

const vscode: ClientAdapter = {
  id: "vscode",
  name: "VS Code",
  serversPath: ["mcpServers"],
  configPaths: (env) => [pathFor(env).join(copilotHome(env), "mcp-config.json")],
  markers: (env) => [copilotHome(env), vscodeUser(env)],
  entry: (launch) => ({ managed: stdio(launch), initial: { tools: ["*"] } }),
};

export const ADAPTERS: readonly ClientAdapter[] = [
  claudeDesktop,
  claudeCode,
  cursor,
  cline,
  windsurf,
  zed,
  vscode,
];

export function findAdapter(id: string): ClientAdapter | undefined {
  return ADAPTERS.find((a) => a.id === id);
}
