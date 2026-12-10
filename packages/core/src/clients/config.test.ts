import { describe, expect, it } from "vitest";
import { ADAPTERS, type Launch } from "./adapters.ts";
import { ConfigFormatError, formattingFor, planConfig } from "./config.ts";
import { unifiedDiff } from "./diff.ts";

const byId = (id: string) => ADAPTERS.find((a) => a.id === id) as (typeof ADAPTERS)[number];
const cursor = byId("cursor");
const zed = byId("zed");

const want = (...ids: string[]) =>
  new Map<string, Launch>(ids.map((id) => [id, { command: "mcpos", args: ["run", id] }]));

describe("planConfig", () => {
  it("creates a file that does not exist", () => {
    const plan = planConfig(cursor, "mcp.json", null, want("git"));
    expect(plan.before).toBeNull();
    expect(plan.changes).toEqual([{ kind: "add", key: "mcpos-git", serverId: "git" }]);
    expect(JSON.parse(plan.after ?? "")).toEqual({
      mcpServers: { "mcpos-git": { command: "mcpos", args: ["run", "git"] } },
    });
    expect(plan.after?.endsWith("\n")).toBe(true);
  });

  it("treats an empty file as a new one", () => {
    expect(planConfig(cursor, "mcp.json", "  \n", want("git")).changes).toHaveLength(1);
  });

  it("does nothing, and plans no write, when the file is already right", () => {
    const first = planConfig(cursor, "mcp.json", null, want("git")).after;
    const again = planConfig(cursor, "mcp.json", first, want("git"));
    expect(again.changes).toEqual([]);
    expect(again.after).toBe(first);
  });

  it("puts back drifted keys but keeps fields the client added", () => {
    const before = JSON.stringify({
      mcpServers: { "mcpos-git": { command: "old", args: ["run", "git"], autoApprove: ["x"] } },
    });
    const plan = planConfig(cursor, "mcp.json", before, want("git"));
    expect(plan.changes).toEqual([{ kind: "update", key: "mcpos-git", serverId: "git" }]);
    expect(JSON.parse(plan.after ?? "").mcpServers["mcpos-git"]).toEqual({
      command: "mcpos",
      args: ["run", "git"],
      autoApprove: ["x"],
    });
  });

  it("replaces an mcpOS entry that is not an object", () => {
    const before = '{"mcpServers": {"mcpos-git": "broken"}}';
    const plan = planConfig(cursor, "mcp.json", before, want("git"));
    expect(plan.changes[0]?.kind).toBe("update");
    expect(JSON.parse(plan.after ?? "").mcpServers["mcpos-git"].command).toBe("mcpos");
  });

  it("removes mcpOS entries that are no longer wanted and leaves the user's", () => {
    const before = JSON.stringify(
      {
        mcpServers: {
          mine: { command: "x" },
          "mcpos-git": { command: "mcpos", args: ["run", "git"] },
          "mcpos-time": { command: "mcpos", args: ["run", "time"] },
        },
      },
      null,
      2,
    );
    const plan = planConfig(cursor, "mcp.json", before, want("git"));
    expect(plan.changes).toEqual([{ kind: "remove", key: "mcpos-time", serverId: "time" }]);
    expect(Object.keys(JSON.parse(plan.after ?? "").mcpServers)).toEqual(["mine", "mcpos-git"]);
  });

  it("never touches a key that only looks similar", () => {
    const before = '{"mcpServers": {"mcpos": {"command": "x"}, "my-mcpos-git": {"command": "y"}}}';
    expect(planConfig(cursor, "mcp.json", before, want()).changes).toEqual([]);
  });

  it("keeps the rest of the file byte for byte", () => {
    const before = '{\n  "a": [1,2,   3],\n  "mcpServers": {}\n}\n';
    const after = planConfig(cursor, "mcp.json", before, want("git")).after ?? "";
    expect(after.startsWith('{\n  "a": [1,2,   3],\n')).toBe(true);
  });

  it("keeps CRLF line endings and a byte order mark", () => {
    const before = '﻿{\r\n  "mcpServers": {\r\n    "mine": {}\r\n  }\r\n}\r\n';
    const after = planConfig(cursor, "mcp.json", before, want("git")).after ?? "";
    expect(after.startsWith("﻿{\r\n")).toBe(true);
    expect(after.replaceAll("\r\n", "").includes("\n")).toBe(false);
  });

  it("keeps comments and trailing commas in Zed's settings", () => {
    const before = '// mine\n{\n  "context_servers": {}, // also mine\n}\n';
    const after = planConfig(zed, "settings.json", before, want("git")).after ?? "";
    expect(after).toContain("// mine");
    expect(after).toContain("// also mine");
    expect(after).toContain('"mcpos-git"');
  });

  it("refuses a file that is not valid JSON, naming the line", () => {
    expect(() => planConfig(cursor, "mcp.json", '{\n  "mcpServers": {\n', want("git"))).toThrow(
      /not valid JSON .* line 3/,
    );
  });

  it("refuses a file whose top level is not an object", () => {
    expect(() => planConfig(cursor, "mcp.json", "[]", want("git"))).toThrow(ConfigFormatError);
  });

  it("refuses a servers value that is not an object", () => {
    expect(() => planConfig(cursor, "mcp.json", '{"mcpServers": []}', want("git"))).toThrow(
      /"mcpServers" .* is not an object/,
    );
  });

  it("treats a null servers value as empty", () => {
    const plan = planConfig(cursor, "mcp.json", '{"mcpServers": null}', want("git"));
    expect(JSON.parse(plan.after ?? "").mcpServers["mcpos-git"]).toBeDefined();
  });

  it("writes mcpOS's own variables into the entry when given", () => {
    const desired = new Map<string, Launch>([
      ["git", { command: "mcpos", args: ["run", "git"], env: { MCPOS_DATA_DIR: "/d" } }],
    ]);
    const after = planConfig(cursor, "mcp.json", null, desired).after ?? "";
    expect(JSON.parse(after).mcpServers["mcpos-git"].env).toEqual({ MCPOS_DATA_DIR: "/d" });
  });
});

describe("formattingFor", () => {
  it("follows the file's indentation", () => {
    expect(formattingFor('{\n    "a": 1\n}')).toMatchObject({ insertSpaces: true, tabSize: 4 });
    expect(formattingFor('{\n\t"a": 1\n}')).toMatchObject({ insertSpaces: false });
    expect(formattingFor("{}")).toMatchObject({ insertSpaces: true, tabSize: 2, eol: "\n" });
  });
});

describe("unifiedDiff", () => {
  it("is empty for equal texts", () => {
    expect(unifiedDiff("a\nb\n", "a\nb\n", "f")).toBe("");
  });

  it("shows changed lines with context", () => {
    const before = ["1", "2", "3", "4", "5", "6", "7", "8"].join("\n");
    const after = ["1", "2", "3", "4", "five", "6", "7", "8"].join("\n");
    expect(unifiedDiff(before, after, "f")).toBe(
      [
        "--- f",
        "+++ f",
        "@@ -2,7 +2,7 @@",
        " 2",
        " 3",
        " 4",
        "-5",
        "+five",
        " 6",
        " 7",
        " 8",
        "",
      ].join("\n"),
    );
  });

  it("diffs a new file against /dev/null", () => {
    expect(unifiedDiff("", "a\n", "f")).toBe("--- /dev/null\n+++ f\n@@ -0,0 +1,1 @@\n+a\n");
  });

  it("splits far-apart changes into separate hunks", () => {
    const lines = Array.from({ length: 30 }, (_, i) => String(i));
    const changed = [...lines];
    changed[2] = "two";
    changed[25] = "twenty-five";
    const diff = unifiedDiff(lines.join("\n"), changed.join("\n"), "f");
    expect(diff.match(/^@@/gm)).toHaveLength(2);
  });
});
