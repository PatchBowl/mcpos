import { resolve } from "node:path";
import { validateCatalogDir } from "./validate.ts";

const dir = resolve(process.argv[2] ?? "catalog");
const report = await validateCatalogDir(dir);

for (const problem of report.problems) {
  const where = problem.path ? ` (${problem.path})` : "";
  console.error(`${problem.file}${where}: ${problem.message}`);
}

if (report.problems.length > 0) {
  console.error(`\n${report.problems.length} problem(s) in ${report.filesChecked} file(s).`);
  process.exit(1);
}

console.log(
  `Catalogue OK: ${report.filesChecked} file(s) checked, ${report.entries.length} entr${
    report.entries.length === 1 ? "y" : "ies"
  }.`,
);
