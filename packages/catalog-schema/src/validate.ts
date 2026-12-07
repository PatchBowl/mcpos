import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { parse } from "yaml";
import { type CatalogEntry, catalogEntrySchema } from "./schema.ts";

export interface EntryProblem {
  file: string;
  path: string;
  message: string;
}

export type ParseResult =
  | { ok: true; entry: CatalogEntry }
  | { ok: false; problems: EntryProblem[] };

/** Parse and check one catalogue YAML document. `file` is used only in messages. */
export function parseEntry(source: string, file: string): ParseResult {
  let data: unknown;
  try {
    data = parse(source, { prettyErrors: true });
  } catch (error) {
    return {
      ok: false,
      problems: [{ file, path: "", message: `not valid YAML: ${(error as Error).message}` }],
    };
  }
  const result = catalogEntrySchema.safeParse(data);
  if (result.success) return { ok: true, entry: result.data };
  return {
    ok: false,
    problems: result.error.issues.map((issue) => ({
      file,
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

export interface CatalogReport {
  entries: CatalogEntry[];
  problems: EntryProblem[];
  filesChecked: number;
}

/**
 * Check every `*.yaml` file in a catalogue directory.
 *
 * Files whose names start with `_` (the template) are checked against the
 * schema but are not part of the catalogue, so their id need not match the
 * file name and they are left out of `entries`.
 */
export async function validateCatalogDir(dir: string): Promise<CatalogReport> {
  const names = (await readdir(dir)).filter((name) => extname(name) === ".yaml").sort();
  const entries: CatalogEntry[] = [];
  const problems: EntryProblem[] = [];
  const ids = new Map<string, string>();

  for (const name of names) {
    const file = join(dir, name);
    const result = parseEntry(await readFile(file, "utf8"), file);
    if (!result.ok) {
      problems.push(...result.problems);
      continue;
    }
    if (name.startsWith("_")) continue;

    const { entry } = result;
    const expected = basename(name, ".yaml");
    if (entry.id !== expected) {
      problems.push({
        file,
        path: "id",
        message: `id "${entry.id}" must match the file name "${expected}"`,
      });
    }
    const clash = ids.get(entry.id);
    if (clash) {
      problems.push({ file, path: "id", message: `id "${entry.id}" is already used by ${clash}` });
    } else {
      ids.set(entry.id, file);
    }
    entries.push(entry);
  }

  return { entries, problems, filesChecked: names.length };
}
