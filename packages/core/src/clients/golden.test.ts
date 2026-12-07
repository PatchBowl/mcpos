import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";
import type { PathEnv } from "../paths.ts";
import { ADAPTERS, type Launch } from "./adapters.ts";
import { planConfig } from "./config.ts";
import { readText } from "./files.ts";

/**
 * Golden files: for every client on every OS, where mcpOS looks for the config
 * and exactly what it writes into it. The fixtures in fixtures/ stand for each
 * client's file as a user would have it: their own servers, comments in Zed's,
 * fields Cline added to an mcpOS entry. Run `bun --bun vitest run -u` to accept
 * a deliberate change, and review the diff of __golden__/ like code.
 */

const OSES: Record<string, PathEnv> = {
  darwin: { platform: "darwin", home: "/Users/ada", env: {} },
  linux: { platform: "linux", home: "/home/ada", env: {} },
  win32: {
    platform: "win32",
    home: "C:\\Users\\ada",
    env: { APPDATA: "C:\\Users\\ada\\AppData\\Roaming" },
  },
};

const LAUNCHER: Record<string, string> = {
  darwin: "/usr/local/bin/mcpos",
  linux: "/home/ada/.local/bin/mcpos",
  win32: "C:\\Users\\ada\\AppData\\Local\\mcpOS\\mcpos.exe",
};

const golden = (name: string) => join(import.meta.dirname, "__golden__", name);

const desiredOn = (os: string) =>
  new Map<string, Launch>(
    ["github", "filesystem"].map((id) => [
      id,
      { command: LAUNCHER[os] as string, args: ["run", id] },
    ]),
  );

describe("config paths", () => {
  it("match the golden list for every client on every OS", async () => {
    const table: Record<string, Record<string, { config: string[]; markers: string[] }>> = {};
    for (const adapter of ADAPTERS) {
      table[adapter.id] = {};
      for (const [os, env] of Object.entries(OSES)) {
        (table[adapter.id] as Record<string, unknown>)[os] = {
          config: adapter.configPaths(env),
          markers: adapter.markers(env),
        };
      }
    }
    await expect(`${JSON.stringify(table, null, 2)}\n`).toMatchFileSnapshot(golden("paths.json"));
  });

  it("follow the overrides each client honours", () => {
    const byId = (id: string) => ADAPTERS.find((a) => a.id === id);
    const linux = (env: Record<string, string>): PathEnv => ({
      platform: "linux",
      home: "/home/ada",
      env,
    });
    expect(byId("zed")?.configPaths(linux({ XDG_CONFIG_HOME: "/cfg" }))).toEqual([
      "/cfg/zed/settings.json",
    ]);
    expect(byId("claude-code")?.configPaths(linux({ CLAUDE_CONFIG_DIR: "/cc" }))).toEqual([
      "/cc/.claude.json",
    ]);
    expect(byId("cline")?.configPaths(linux({ CLINE_MCP_SETTINGS_PATH: "/x/cline.json" }))[0]).toBe(
      "/x/cline.json",
    );
    expect(byId("vscode")?.configPaths(linux({ COPILOT_HOME: "/co" }))).toEqual([
      "/co/mcp-config.json",
    ]);
    expect(byId("claude-desktop")?.configPaths(linux({ XDG_CONFIG_HOME: "/cfg" }))).toEqual([
      "/cfg/Claude/claude_desktop_config.json",
    ]);
  });
});

describe.each(ADAPTERS.map((a) => [a.id, a] as const))("%s config", (id, adapter) => {
  const fixture = readText(join(import.meta.dirname, "fixtures", `${id}.json`));

  it.each(Object.keys(OSES))("matches the golden file on %s", async (os) => {
    const plan = planConfig(adapter, `${id}.json`, fixture, desiredOn(os));
    expect(plan.changes.length).toBeGreaterThan(0);
    await expect(plan.after).toMatchFileSnapshot(golden(`${id}.${os}.json`));

    // Syncing again finds nothing to do.
    expect(planConfig(adapter, `${id}.json`, plan.after, desiredOn(os)).changes).toEqual([]);
  });

  it("removes only its own entries", () => {
    const written = planConfig(adapter, `${id}.json`, fixture, desiredOn("linux")).after;
    const cleared = planConfig(adapter, `${id}.json`, written, new Map()).after ?? "";
    const servers = adapter.serversPath.reduce<unknown>(
      (node, key) => (node as Record<string, unknown> | undefined)?.[key],
      parse(cleared),
    ) as Record<string, unknown> | undefined;
    expect(Object.keys(servers ?? {}).filter((k) => k.startsWith("mcpos-"))).toEqual([]);
    const userKeys = Object.keys(
      (adapter.serversPath.reduce<unknown>(
        (node, key) => (node as Record<string, unknown> | undefined)?.[key],
        parse(fixture ?? "{}"),
      ) as Record<string, unknown> | undefined) ?? {},
    ).filter((k) => !k.startsWith("mcpos-"));
    expect(Object.keys(servers ?? {})).toEqual(userKeys);
  });

  it("points its entries at the launcher, never at a server or a secret", () => {
    const after = planConfig(adapter, `${id}.json`, fixture, desiredOn("darwin")).after ?? "";
    const servers = adapter.serversPath.reduce<unknown>(
      (node, key) => (node as Record<string, unknown> | undefined)?.[key],
      parse(after),
    ) as Record<string, { command: string; args: string[] }>;
    const owned = Object.entries(servers).filter(([key]) => key.startsWith("mcpos-"));
    expect(owned.map(([key]) => key).sort()).toEqual(
      ["mcpos-filesystem", "mcpos-github"].filter((k) => k in servers),
    );
    for (const [key, entry] of owned) {
      expect(entry.command).toBe(LAUNCHER.darwin);
      expect(entry.args).toEqual(["run", key.slice("mcpos-".length)]);
      expect(JSON.stringify(entry)).not.toMatch(/npx|docker|uvx|TOKEN|KEY/);
    }
  });
});

it("keeps the golden fixtures in the repository's line endings", () => {
  const text = readFileSync(join(import.meta.dirname, "fixtures", "zed.json"), "utf8");
  expect(text.includes("\r\n")).toBe(false);
});
