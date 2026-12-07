import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { catalogJsonSchema, pinnedArgs, placeholdersIn } from "./schema.ts";
import { parseEntry, parseManifest } from "./validate.ts";

const base = {
  id: "demo",
  name: "Demo",
  description: "A demo server.",
  category: "dev-tools",
  source: { type: "npm", package: "demo-mcp", version: "1.2.3" },
  runtime: { command: "npx", args: ["-y", "demo-mcp@1.2.3"] },
  license: "MIT",
};

type Patch = Record<string, unknown>;
const entry = (patch: Patch = {}) => stringify({ ...base, ...patch });
const problems = (patch: Patch) => {
  const result = parseEntry(entry(patch), "demo.yaml");
  return result.ok ? [] : result.problems.map((p) => `${p.path}: ${p.message}`);
};

describe("version pinning", () => {
  it("accepts an npm entry that runs the pinned version", () => {
    expect(problems({})).toEqual([]);
  });

  it("requires source.version in the catalogue", () => {
    expect(problems({ source: { type: "npm", package: "demo-mcp" } })[0]).toMatch(
      /^source.version/,
    );
  });

  it.each(["^1.2.3", "~1.2", "1.x", "1.x || 2", "latest", "*"])(
    "rejects the range %s",
    (version) => {
      expect(problems({ source: { type: "npm", package: "demo-mcp", version } })[0]).toMatch(
        /^source.version: must be an exact version/,
      );
    },
  );

  it("rejects a runtime that does not start the pinned version", () => {
    const found = problems({ runtime: { command: "npx", args: ["-y", "demo-mcp@latest"] } });
    expect(found).toEqual([
      'runtime.args: runtime must start the pinned version: add "demo-mcp@1.2.3" to args',
    ]);
  });

  it("accepts pypi pins written with @ or ==", () => {
    for (const arg of ["demo-mcp@1.2.3", "demo-mcp==1.2.3"]) {
      expect(
        problems({
          source: { type: "pypi", package: "demo-mcp", version: "1.2.3" },
          runtime: { command: "uvx", args: [arg] },
        }),
      ).toEqual([]);
    }
  });

  it("knows the pinned argument for each source type", () => {
    expect(pinnedArgs({ type: "npm", package: "@a/b", version: "1.0.0" })).toEqual(["@a/b@1.0.0"]);
    expect(pinnedArgs({ type: "docker", package: "ghcr.io/a/b", version: "v1" })).toEqual([
      "ghcr.io/a/b:v1",
    ]);
    const digest = `sha256:${"a".repeat(64)}`;
    expect(pinnedArgs({ type: "docker", package: "a/b", version: digest })).toEqual([
      `a/b@${digest}`,
    ]);
    expect(pinnedArgs({ type: "github", repo: "a/b", version: "v1" })).toEqual([]);
  });
});

describe("secrets", () => {
  it("requires a type on every catalogue secret", () => {
    const found = problems({ secrets: [{ key: "API_KEY", description: "Key" }] });
    expect(found[0]).toMatch(/^secrets.0.type/);
  });

  it("never allows a secret in the arguments", () => {
    const found = problems({
      runtime: { command: "npx", args: ["-y", "demo-mcp@1.2.3", "--key=${API_KEY}"] },
      secrets: [{ key: "API_KEY", description: "Key", type: "api-key" }],
    });
    expect(found).toEqual([
      "runtime.args.2: secret API_KEY must not appear in arguments; secrets reach the server only through its environment",
    ]);
  });

  it("rejects the same key as both a secret and a setting", () => {
    const found = problems({
      secrets: [{ key: "TOKEN", description: "T", type: "token" }],
      settings: [{ key: "TOKEN", description: "T" }],
    });
    expect(found).toEqual(["settings.0.key: key TOKEN is already declared in secrets"]);
  });
});

describe("settings and placeholders", () => {
  it("finds placeholders anywhere in an argument", () => {
    expect(placeholdersIn(["--ref=${REF}", "${A}:${B}", "${REF}"])).toEqual(["REF", "A", "B"]);
  });

  it("rejects a placeholder that is not a declared setting", () => {
    const found = problems({
      runtime: { command: "npx", args: ["-y", "demo-mcp@1.2.3", "${ROOT}"] },
    });
    expect(found).toEqual(["runtime.args.2: placeholder ${ROOT} is not declared under settings"]);
  });

  it("needs a setting used in args to be required or have a default", () => {
    const args = ["-y", "demo-mcp@1.2.3", "--ref=${REF}"];
    expect(
      problems({ runtime: { command: "npx", args }, settings: [{ key: "REF", description: "R" }] }),
    ).toHaveLength(1);
    expect(
      problems({
        runtime: { command: "npx", args },
        settings: [{ key: "REF", description: "R", default: "main" }],
      }),
    ).toEqual([]);
  });

  it("keeps a path-list placeholder as a whole argument", () => {
    const settings = [{ key: "DIRS", description: "D", type: "path-list", required: true }];
    expect(
      problems({
        runtime: { command: "npx", args: ["-y", "demo-mcp@1.2.3", "${DIRS}"] },
        settings,
      }),
    ).toEqual([]);
    expect(
      problems({
        runtime: { command: "npx", args: ["-y", "demo-mcp@1.2.3", "--dirs=${DIRS}"] },
        settings,
      }),
    ).toEqual(["runtime.args.2: path-list setting DIRS must be a whole argument on its own"]);
  });
});

describe("docker", () => {
  const docker = (args: string[]) => ({
    source: { type: "docker", package: "ghcr.io/demo/mcp", version: "v1" },
    runtime: { command: "docker", args },
    secrets: [{ key: "TOKEN", description: "T", type: "token" }],
  });

  it("passes each secret into the container by name", () => {
    expect(problems(docker(["run", "-i", "--rm", "-e", "TOKEN", "ghcr.io/demo/mcp:v1"]))).toEqual(
      [],
    );
  });

  it("flags a secret the container would never see", () => {
    expect(problems(docker(["run", "-i", "--rm", "ghcr.io/demo/mcp:v1"]))[0]).toMatch(
      /must pass TOKEN into the container/,
    );
  });
});

describe("server manifests (mcpos.yaml, patchbowl.yaml)", () => {
  // As shipped by PatchBowl/mcp-server-template.
  const templateManifest = `
id: mcp-server-template
name: MCP Server Template
description: >
  Example server with a greeting tool and a word-count tool.
category: other
source:
  type: npm
  package: "@patchbowl/mcp-server-template"
runtime:
  command: npx
  args: ["-y", "@patchbowl/mcp-server-template"]
license: MIT
homepage: https://github.com/patchbowl/mcp-server-template
maintainer: "@patchbowl"
secrets: []
tags: ["template", "example"]
verified: false
`;

  it("accepts the mcp-server-template's patchbowl.yaml", () => {
    expect(parseManifest(templateManifest, "patchbowl.yaml").ok).toBe(true);
  });

  it("would need a pinned version to enter the catalogue", () => {
    const result = parseEntry(templateManifest, "mcp-server-template.yaml");
    expect(result.ok).toBe(false);
  });

  it("allows untyped secrets in a manifest", () => {
    const manifest = templateManifest.replace(
      "secrets: []",
      "secrets:\n  - key: EXAMPLE_API_KEY\n    description: Key\n",
    );
    expect(parseManifest(manifest, "patchbowl.yaml").ok).toBe(true);
  });
});

describe("catalog/schema.json", () => {
  it("is generated from the Zod schema and committed up to date", async () => {
    const file = resolve(import.meta.dirname, "../../../catalog/schema.json");
    const committed = JSON.parse(await readFile(file, "utf8"));
    expect(committed).toEqual(catalogJsonSchema());
  });

  it("requires a pinned version and typed secrets", () => {
    const schema = catalogJsonSchema() as {
      properties: {
        source: { oneOf?: { required: string[] }[]; anyOf?: { required: string[] }[] };
        secrets: { items: { required: string[] } };
      };
    };
    const variants = schema.properties.source.oneOf ?? schema.properties.source.anyOf ?? [];
    expect(variants.length).toBe(4);
    for (const variant of variants) expect(variant.required).toContain("version");
    expect(schema.properties.secrets.items.required).toContain("type");
  });
});
