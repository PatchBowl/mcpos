import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseEntry, validateCatalogDir } from "./validate.ts";

const repoCatalog = resolve(import.meta.dirname, "../../../catalog");

const valid = `
id: demo-server
name: Demo
description: A demo server.
category: dev-tools
source:
  type: npm
  package: "@demo/mcp-server"
  version: "1.0.0"
runtime:
  command: npx
  args: ["-y", "@demo/mcp-server@1.0.0"]
license: MIT
`;

describe("parseEntry", () => {
  it("accepts the template shipped in catalog/", async () => {
    const source = await readFile(join(repoCatalog, "_template.yaml"), "utf8");
    const result = parseEntry(source, "_template.yaml");
    expect(result.ok).toBe(true);
  });

  it("fills defaults for optional fields", () => {
    const result = parseEntry(valid, "demo-server.yaml");
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.entry.secrets).toEqual([]);
    expect(result.entry.tags).toEqual([]);
    expect(result.entry.verified).toBe(false);
  });

  it("accepts a github source with a repo", () => {
    const source = valid.replace(
      'type: npm\n  package: "@demo/mcp-server"\n  version: "1.0.0"',
      'type: github\n  repo: demo/mcp-server\n  version: "v1.0.0"',
    );
    expect(parseEntry(source, "x.yaml").ok).toBe(true);
  });

  it("rejects an unknown category", () => {
    const result = parseEntry(valid.replace("dev-tools", "games"), "x.yaml");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]?.path).toBe("category");
  });

  it("rejects unknown fields so typos do not pass silently", () => {
    const result = parseEntry(`${valid}licence: MIT\n`, "x.yaml");
    expect(result.ok).toBe(false);
  });

  it("rejects a secret key that is not an environment variable name", () => {
    const result = parseEntry(
      `${valid}secrets:\n  - key: api-key\n    description: Key\n    type: api-key\n`,
      "x.yaml",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]?.path).toBe("secrets.0.key");
  });

  it("rejects duplicate secret keys", () => {
    const secrets =
      "secrets:\n  - key: API_KEY\n    description: A\n    type: token\n  - key: API_KEY\n    description: B\n    type: token\n";
    const result = parseEntry(`${valid}${secrets}`, "x.yaml");
    expect(result.ok).toBe(false);
  });

  it("reports broken YAML instead of throwing", () => {
    const result = parseEntry("id: [unclosed", "x.yaml");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]?.message).toMatch(/not valid YAML/);
  });
});

describe("validateCatalogDir", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "mcpos-catalog-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("passes the catalogue in this repository", async () => {
    const report = await validateCatalogDir(repoCatalog);
    expect(report.problems).toEqual([]);
  });

  it("checks the template but leaves it out of the entries", async () => {
    await writeFile(join(dir, "_template.yaml"), valid);
    const report = await validateCatalogDir(dir);
    expect(report.problems).toEqual([]);
    expect(report.entries).toHaveLength(0);
    expect(report.filesChecked).toBe(1);
  });

  it("requires the id to match the file name", async () => {
    await writeFile(join(dir, "other-name.yaml"), valid);
    const report = await validateCatalogDir(dir);
    expect(report.problems.map((p) => p.path)).toEqual(["id"]);
  });

  it("ignores files that are not YAML", async () => {
    await writeFile(join(dir, "demo-server.yaml"), valid);
    await writeFile(join(dir, "README.md"), "# not an entry");
    const report = await validateCatalogDir(dir);
    expect(report.problems).toEqual([]);
    expect(report.entries.map((e) => e.id)).toEqual(["demo-server"]);
  });
});
