import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type CatalogBundle,
  type CatalogEntry,
  type Fetch,
  parseBundle,
} from "@mcpos/catalog-schema";
import { VERSION } from "../constants.ts";
import bundledJson from "./catalog.json" with { type: "json" };

/** Where `mcpos catalog refresh` fetches the latest reviewed catalogue from. */
export const CATALOG_URL =
  "https://raw.githubusercontent.com/PatchBowl/patchbowl-mcp/main/packages/core/src/catalog/catalog.json";

/** The refreshed catalogue, kept in the data directory. */
export const CATALOG_CACHE_FILE = "catalog.json";

interface CacheFile {
  fetchedAt: string;
  url: string;
  /** The mcpOS build that fetched it. A newer build trusts its own bundle instead. */
  mcposVersion: string;
  bundle: CatalogBundle;
}

let bundled: CatalogBundle | undefined;

/** The catalogue compiled into this build. */
export function bundledCatalog(): CatalogBundle {
  if (!bundled) {
    const result = parseBundle(bundledJson);
    if (!result.ok) throw new Error(`The bundled catalogue is invalid: ${result.error}`);
    bundled = result.bundle;
  }
  return bundled;
}

export interface LoadedCatalog {
  entries: CatalogEntry[];
  source: "bundled" | "refreshed";
  fetchedAt?: string;
  /** Set when a refreshed copy exists but could not be used. */
  warning?: string;
}

/** The refreshed catalogue if there is a usable one, otherwise the bundled one. */
export async function loadCatalog(dataDir: string): Promise<LoadedCatalog> {
  const fallback = (warning?: string): LoadedCatalog => ({
    entries: bundledCatalog().entries,
    source: "bundled",
    ...(warning ? { warning } : {}),
  });

  let raw: string;
  try {
    raw = await readFile(join(dataDir, CATALOG_CACHE_FILE), "utf8");
  } catch {
    return fallback();
  }

  let cache: Partial<CacheFile>;
  try {
    cache = JSON.parse(raw) as Partial<CacheFile>;
  } catch {
    return fallback("the refreshed catalogue is not valid JSON; using the bundled one");
  }
  if (cache.mcposVersion !== VERSION) return fallback();

  const result = parseBundle(cache.bundle);
  if (!result.ok) {
    return fallback(`the refreshed catalogue is invalid (${result.error}); using the bundled one`);
  }
  return {
    entries: result.bundle.entries,
    source: "refreshed",
    ...(cache.fetchedAt ? { fetchedAt: cache.fetchedAt } : {}),
  };
}

export function findEntry(entries: readonly CatalogEntry[], id: string): CatalogEntry | undefined {
  return entries.find((entry) => entry.id === id);
}

export interface RefreshOptions {
  dataDir: string;
  fetch?: Fetch;
  url?: string;
  now?: () => Date;
}

export interface RefreshResult {
  count: number;
  added: string[];
  removed: string[];
  url: string;
}

/**
 * Downloads the catalogue, checks every entry against the schema and only then
 * replaces the local copy. A bad download never replaces a good catalogue.
 */
export async function refreshCatalog(options: RefreshOptions): Promise<RefreshResult> {
  const url = options.url ?? CATALOG_URL;
  if (!url.startsWith("https://")) throw new Error(`catalogue URL must use https: ${url}`);

  const fetchImpl = options.fetch ?? fetch;
  const response = await fetchImpl(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`could not download the catalogue: HTTP ${response.status}`);

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error("the downloaded catalogue is not valid JSON");
  }
  const result = parseBundle(data);
  if (!result.ok) throw new Error(`the downloaded catalogue was rejected: ${result.error}`);

  const before = new Set((await loadCatalog(options.dataDir)).entries.map((e) => e.id));
  const after = new Set(result.bundle.entries.map((e) => e.id));

  const cache: CacheFile = {
    fetchedAt: (options.now?.() ?? new Date()).toISOString(),
    url,
    mcposVersion: VERSION,
    bundle: result.bundle,
  };
  await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
  const target = join(options.dataDir, CATALOG_CACHE_FILE);
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(cache, null, 2)}\n`, { mode: 0o644 });
  await rename(temp, target);

  return {
    count: after.size,
    added: [...after].filter((id) => !before.has(id)).sort(),
    removed: [...before].filter((id) => !after.has(id)).sort(),
    url,
  };
}
