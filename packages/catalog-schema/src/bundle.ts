import { type CatalogEntry, catalogEntrySchema } from "./schema.ts";

/** Bumped when the bundle shape changes in a way older mcpOS builds cannot read. */
export const BUNDLE_FORMAT = 1;

export interface CatalogBundle {
  format: typeof BUNDLE_FORMAT;
  entries: CatalogEntry[];
}

/**
 * The catalogue as shipped inside mcpOS: every entry, sorted by id. There is no
 * timestamp, so the same catalogue always produces the same bytes and CI can
 * check the committed bundle is current.
 */
export function buildBundle(entries: readonly CatalogEntry[]): CatalogBundle {
  return {
    format: BUNDLE_FORMAT,
    entries: [...entries].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export function serializeBundle(bundle: CatalogBundle): string {
  return `${JSON.stringify(bundle, null, 2)}\n`;
}

export type BundleResult = { ok: true; bundle: CatalogBundle } | { ok: false; error: string };

/** Checks a bundle from disk or the network before mcpOS trusts it. */
export function parseBundle(data: unknown): BundleResult {
  if (typeof data !== "object" || data === null) {
    return { ok: false, error: "catalogue bundle is not a JSON object" };
  }
  const { format, entries } = data as { format?: unknown; entries?: unknown };
  if (format !== BUNDLE_FORMAT) {
    return {
      ok: false,
      error: `catalogue bundle format ${String(format)} is not supported by this mcpOS (expects ${BUNDLE_FORMAT})`,
    };
  }
  if (!Array.isArray(entries)) return { ok: false, error: "catalogue bundle has no entries list" };

  const parsed: CatalogEntry[] = [];
  const ids = new Set<string>();
  for (const [index, raw] of entries.entries()) {
    const result = catalogEntrySchema.safeParse(raw);
    if (!result.success) {
      const issue = result.error.issues[0];
      const where = issue?.path.length ? ` (${issue.path.map(String).join(".")})` : "";
      return { ok: false, error: `entry ${index}${where}: ${issue?.message ?? "invalid"}` };
    }
    if (ids.has(result.data.id)) {
      return { ok: false, error: `entry ${index}: duplicate id ${result.data.id}` };
    }
    ids.add(result.data.id);
    parsed.push(result.data);
  }
  return { ok: true, bundle: { format: BUNDLE_FORMAT, entries: parsed } };
}
