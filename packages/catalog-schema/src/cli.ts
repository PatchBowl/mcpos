import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildBundle, serializeBundle } from "./bundle.ts";
import { checkCatalogOnRegistries } from "./registry.ts";
import { catalogJsonSchema } from "./schema.ts";
import { validateCatalogDir } from "./validate.ts";

/**
 * Catalogue maintenance, run from the repository root:
 *
 *   bun packages/catalog-schema/src/cli.ts validate      check catalog/*.yaml
 *   bun packages/catalog-schema/src/cli.ts registries    check each pinned package exists
 *   bun packages/catalog-schema/src/cli.ts schema [--check]   write or check catalog/schema.json
 *   bun packages/catalog-schema/src/cli.ts bundle [--check]   write or check the bundled catalogue
 */

const root = resolve(import.meta.dirname, "../../..");
const catalogDir = resolve(root, "catalog");
const schemaFile = resolve(catalogDir, "schema.json");
const bundleFile = resolve(root, "packages/core/src/catalog/catalog.json");

const [command = "validate", ...flags] = process.argv.slice(2);
const check = flags.includes("--check");

async function loadValid() {
  const report = await validateCatalogDir(catalogDir);
  for (const problem of report.problems) {
    const where = problem.path ? ` (${problem.path})` : "";
    console.error(`${problem.file}${where}: ${problem.message}`);
  }
  if (report.problems.length > 0) {
    console.error(`\n${report.problems.length} problem(s) in ${report.filesChecked} file(s).`);
    process.exit(1);
  }
  return report;
}

async function writeOrCheck(file: string, content: string, fix: string) {
  if (check) {
    const current = await readFile(file, "utf8").catch(() => "");
    if (current !== content) {
      console.error(`${file} is out of date. Run: ${fix}`);
      process.exit(1);
    }
    console.log(`${file} is up to date.`);
    return;
  }
  await writeFile(file, content);
  console.log(`Wrote ${file}`);
}

switch (command) {
  case "validate": {
    const report = await loadValid();
    const n = report.entries.length;
    console.log(
      `Catalogue OK: ${report.filesChecked} file(s) checked, ${n} entr${n === 1 ? "y" : "ies"}.`,
    );
    break;
  }
  case "registries": {
    const report = await loadValid();
    const githubToken = process.env.GITHUB_TOKEN;
    const results = await checkCatalogOnRegistries(report.entries, {
      ...(githubToken ? { githubToken } : {}),
    });
    for (const result of results) {
      console.log(`${result.ok ? "ok  " : "FAIL"} ${result.id}: ${result.message}`);
    }
    const failed = results.filter((r) => !r.ok).length;
    if (failed > 0) {
      console.error(`\n${failed} of ${results.length} pinned package(s) could not be found.`);
      process.exit(1);
    }
    console.log(`\nAll ${results.length} pinned packages exist.`);
    break;
  }
  case "schema":
    await writeOrCheck(
      schemaFile,
      `${JSON.stringify(catalogJsonSchema(), null, 2)}\n`,
      "bun run catalog:schema",
    );
    break;
  case "bundle": {
    const report = await loadValid();
    await writeOrCheck(
      bundleFile,
      serializeBundle(buildBundle(report.entries)),
      "bun run catalog:bundle",
    );
    break;
  }
  default:
    console.error(`Unknown command "${command}". Use validate, registries, schema or bundle.`);
    process.exit(2);
}
