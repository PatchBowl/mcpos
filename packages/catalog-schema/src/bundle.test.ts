import { describe, expect, it } from "vitest";
import { BUNDLE_FORMAT, buildBundle, parseBundle, serializeBundle } from "./bundle.ts";
import { type CatalogEntry, catalogEntrySchema } from "./schema.ts";

const make = (id: string): CatalogEntry =>
  catalogEntrySchema.parse({
    id,
    name: id,
    description: "d",
    category: "other",
    source: { type: "npm", package: id, version: "1.0.0" },
    runtime: { command: "npx", args: ["-y", `${id}@1.0.0`] },
    license: "MIT",
  });

describe("bundle", () => {
  it("sorts entries by id and is byte-for-byte stable", () => {
    const one = serializeBundle(buildBundle([make("b"), make("a")]));
    const two = serializeBundle(buildBundle([make("a"), make("b")]));
    expect(one).toBe(two);
    expect(JSON.parse(one).entries.map((e: CatalogEntry) => e.id)).toEqual(["a", "b"]);
  });

  it("round-trips through parseBundle", () => {
    const bundle = buildBundle([make("a")]);
    expect(parseBundle(JSON.parse(serializeBundle(bundle)))).toEqual({ ok: true, bundle });
  });

  it("rejects another format", () => {
    const result = parseBundle({ format: BUNDLE_FORMAT + 1, entries: [] });
    expect(result.ok).toBe(false);
  });

  it("rejects an entry that fails the schema", () => {
    const bad = { ...make("a"), source: { type: "npm", package: "a" } };
    const result = parseBundle({ format: BUNDLE_FORMAT, entries: [bad] });
    expect(result).toEqual({
      ok: false,
      error: "entry 0 (source.version): Invalid input: expected string, received undefined",
    });
  });

  it("rejects duplicate ids", () => {
    const result = parseBundle({ format: BUNDLE_FORMAT, entries: [make("a"), make("a")] });
    expect(result.ok).toBe(false);
  });

  it("rejects things that are not bundles", () => {
    expect(parseBundle(null).ok).toBe(false);
    expect(parseBundle({ format: BUNDLE_FORMAT }).ok).toBe(false);
  });
});
