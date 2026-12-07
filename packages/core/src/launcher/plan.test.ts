import { type CatalogEntry, catalogEntrySchema } from "@mcpos/catalog-schema";
import { describe, expect, it } from "vitest";
import { childEnv, LaunchError, makeRedactor, parsePathList, planLaunch } from "./plan.ts";

const entry = (patch: Record<string, unknown> = {}): CatalogEntry =>
  catalogEntrySchema.parse({
    id: "demo",
    name: "Demo",
    description: "d",
    category: "other",
    source: { type: "npm", package: "demo", version: "1.0.0" },
    runtime: { command: "npx", args: ["-y", "demo@1.0.0"] },
    license: "MIT",
    ...patch,
  });

const none = { settings: new Map<string, string>(), secrets: new Map<string, string>() };

describe("planLaunch", () => {
  it("passes secrets through the environment only", () => {
    const plan = planLaunch(
      entry({ secrets: [{ key: "TOKEN", description: "t", type: "token" }] }),
      { ...none, secrets: new Map([["TOKEN", "abc123"]]) },
    );
    expect(plan).toEqual({
      command: "npx",
      args: ["-y", "demo@1.0.0"],
      env: { TOKEN: "abc123" },
    });
  });

  it("lists everything missing, with the command to fix each", () => {
    const e = entry({
      secrets: [
        { key: "TOKEN", description: "t", type: "token" },
        { key: "EXTRA", description: "e", type: "token", required: false },
      ],
      settings: [{ key: "ROOT", description: "r", required: true }],
    });
    try {
      planLaunch(e, none);
      throw new Error("expected a LaunchError");
    } catch (error) {
      expect(error).toBeInstanceOf(LaunchError);
      expect((error as LaunchError).missing).toEqual({ secrets: ["TOKEN"], settings: ["ROOT"] });
      expect((error as Error).message).toContain("mcpos secrets set demo TOKEN");
      expect((error as Error).message).toContain("mcpos settings set demo ROOT <value>");
    }
  });

  it("fills placeholders and expands path lists into separate arguments", () => {
    const e = entry({
      runtime: { command: "npx", args: ["-y", "demo@1.0.0", "--ref=${REF}", "${DIRS}"] },
      settings: [
        { key: "REF", description: "r", required: true },
        { key: "DIRS", description: "d", type: "path-list", required: true },
      ],
    });
    const plan = planLaunch(e, {
      ...none,
      settings: new Map([
        ["REF", "abc"],
        ["DIRS", JSON.stringify(["/one", "/two words"])],
      ]),
    });
    expect(plan.args).toEqual(["-y", "demo@1.0.0", "--ref=abc", "/one", "/two words"]);
    expect(plan.env).toEqual({});
  });

  it("puts settings not used in args into the environment, with defaults", () => {
    const e = entry({
      settings: [
        { key: "API_URL", description: "u", type: "url", default: "https://example.com" },
        { key: "MODE", description: "m" },
      ],
    });
    expect(planLaunch(e, none).env).toEqual({ API_URL: "https://example.com" });
    expect(planLaunch(e, { ...none, settings: new Map([["MODE", "fast"]]) }).env).toEqual({
      API_URL: "https://example.com",
      MODE: "fast",
    });
  });

  it("leaves optional secrets out when they are not set", () => {
    const e = entry({
      secrets: [{ key: "KEY", description: "k", type: "api-key", required: false }],
    });
    expect(planLaunch(e, none).env).toEqual({});
  });
});

describe("parsePathList", () => {
  it("reads JSON lists and plain single paths", () => {
    expect(parsePathList('["/a","/b"]')).toEqual(["/a", "/b"]);
    expect(parsePathList("/a")).toEqual(["/a"]);
    expect(parsePathList("")).toEqual([]);
  });
});

describe("childEnv", () => {
  it("drops mcpOS's own variables, the master key above all", () => {
    const env = childEnv(
      { PATH: "/bin", MCPOS_MASTER_KEY: "k", mcpos_port: "1", HOME: "/h", UNSET: undefined },
      { TOKEN: "t" },
    );
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", TOKEN: "t" });
  });
});

describe("makeRedactor", () => {
  it("hides secret values in log lines, longest first", () => {
    const redact = makeRedactor(["abcd1234", "abcd", "xy"]);
    expect(redact("token abcd1234 and abcd and xy")).toBe("token [redacted] and [redacted] and xy");
  });

  it("does nothing without secrets", () => {
    expect(makeRedactor([])("plain")).toBe("plain");
  });
});
