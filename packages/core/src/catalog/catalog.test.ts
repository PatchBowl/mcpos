import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildBundle,
  type Fetch,
  serializeBundle,
  validateCatalogDir,
} from "@mcpos/catalog-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  bundledCatalog,
  CATALOG_CACHE_FILE,
  CATALOG_URL,
  findEntry,
  loadCatalog,
  refreshCatalog,
} from "./index.ts";

const repoCatalog = resolve(import.meta.dirname, "../../../../catalog");

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "mcpos-core-"));
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

const serve =
  (body: unknown, status = 200): Fetch =>
  async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

describe("bundled catalogue", () => {
  it("matches catalog/*.yaml exactly (run bun run catalog:bundle if this fails)", async () => {
    const report = await validateCatalogDir(repoCatalog);
    expect(report.problems).toEqual([]);
    const committed = await readFile(resolve(import.meta.dirname, "catalog.json"), "utf8");
    expect(committed).toBe(serializeBundle(buildBundle(report.entries)));
  });

  it("holds the 20 starter servers from the build plan", () => {
    const ids = bundledCatalog().entries.map((e) => e.id);
    expect(ids).toHaveLength(20);
    for (const id of ["filesystem", "github", "postgres", "playwright", "time"]) {
      expect(ids).toContain(id);
    }
  });

  it("pins every entry", () => {
    for (const entry of bundledCatalog().entries) expect(entry.source.version).toBeTruthy();
  });

  it("finds an entry by id", () => {
    expect(findEntry(bundledCatalog().entries, "git")?.name).toBe("Git");
    expect(findEntry(bundledCatalog().entries, "nope")).toBeUndefined();
  });
});

describe("loadCatalog", () => {
  it("uses the bundled catalogue when nothing was refreshed", async () => {
    const loaded = await loadCatalog(dataDir);
    expect(loaded.source).toBe("bundled");
    expect(loaded.entries).toHaveLength(bundledCatalog().entries.length);
    expect(loaded.warning).toBeUndefined();
  });

  it("falls back with a warning when the refreshed copy is corrupt", async () => {
    await writeFile(join(dataDir, CATALOG_CACHE_FILE), "{not json");
    const loaded = await loadCatalog(dataDir);
    expect(loaded.source).toBe("bundled");
    expect(loaded.warning).toMatch(/not valid JSON/);
  });

  it("ignores a copy refreshed by another mcpOS version", async () => {
    const bundle = { format: 1, entries: bundledCatalog().entries.slice(0, 1) };
    await writeFile(
      join(dataDir, CATALOG_CACHE_FILE),
      JSON.stringify({ fetchedAt: "x", url: CATALOG_URL, mcposVersion: "0.0.0-old", bundle }),
    );
    const loaded = await loadCatalog(dataDir);
    expect(loaded.source).toBe("bundled");
  });
});

describe("refreshCatalog", () => {
  const two = { format: 1, entries: bundledCatalog().entries.slice(0, 2) };

  it("stores a valid download and reports what changed", async () => {
    const result = await refreshCatalog({
      dataDir,
      fetch: serve(two),
      now: () => new Date("2026-12-07T00:00:00Z"),
    });
    expect(result.count).toBe(2);
    expect(result.added).toEqual([]);
    expect(result.removed).toHaveLength(bundledCatalog().entries.length - 2);
    expect(result.url).toBe(CATALOG_URL);

    const loaded = await loadCatalog(dataDir);
    expect(loaded.source).toBe("refreshed");
    expect(loaded.fetchedAt).toBe("2026-12-07T00:00:00.000Z");
    expect(loaded.entries.map((e) => e.id)).toEqual(two.entries.map((e) => e.id));
  });

  it("creates the data directory if it is missing", async () => {
    const nested = join(dataDir, "a", "b");
    await refreshCatalog({ dataDir: nested, fetch: serve(two) });
    expect((await stat(join(nested, CATALOG_CACHE_FILE))).isFile()).toBe(true);
  });

  it("keeps the current catalogue when the download is rejected", async () => {
    await refreshCatalog({ dataDir, fetch: serve(two) });
    const bad = { format: 1, entries: [{ ...two.entries[0], source: { type: "npm" } }] };
    await expect(refreshCatalog({ dataDir, fetch: serve(bad) })).rejects.toThrow(/rejected/);
    expect((await loadCatalog(dataDir)).entries).toHaveLength(2);
  });

  it("rejects HTTP errors, broken JSON and plain http URLs", async () => {
    await expect(refreshCatalog({ dataDir, fetch: serve("x", 500) })).rejects.toThrow(/HTTP 500/);
    await expect(refreshCatalog({ dataDir, fetch: serve("{oops") })).rejects.toThrow(/JSON/);
    await expect(
      refreshCatalog({ dataDir, fetch: serve(two), url: "http://example.com/catalog.json" }),
    ).rejects.toThrow(/https/);
  });
});
