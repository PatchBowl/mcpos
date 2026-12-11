// Compiles the mcpos binary with the web UI inside it.
//
//   bun scripts/build.ts [--outfile dist/mcpos] [--target bun-linux-x64]
//
// Build the UI first (bun run build:ui). Every file in packages/ui/dist is
// embedded, and packages/core/src/service/ui-assets.ts is swapped for a module
// that maps each URL path to its embedded copy.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { assetsFromDir } from "../packages/core/src/service/ui.ts";

const { values } = parseArgs({
  options: {
    outfile: { type: "string", default: "dist/mcpos" },
    target: { type: "string" },
  },
});

const root = resolve(import.meta.dir, "..");
const uiDist = resolve(root, "packages/ui/dist");
const assets = assetsFromDir(uiDist);
if (!existsSync(resolve(uiDist, "index.html"))) {
  console.error('The web UI is not built: run "bun run build:ui" first.');
  process.exit(1);
}

const lines: string[] = [];
const entries: string[] = [];
[...assets].forEach(([urlPath, file], i) => {
  lines.push(`import a${i} from ${JSON.stringify(file)} with { type: "file" };`);
  entries.push(`  ${JSON.stringify(urlPath)}: a${i},`);
});
const embedded = `${lines.join("\n")}
export const EMBEDDED_UI: Readonly<Record<string, string>> | null = {
${entries.join("\n")}
};
`;

// Windows needs the .exe, as `bun build --compile` adds it; bash finds it as ./dist/mcpos.
const windows = values.target ? values.target.includes("windows") : process.platform === "win32";
const outfile =
  windows && !values.outfile.toLowerCase().endsWith(".exe")
    ? `${values.outfile}.exe`
    : values.outfile;

const result = await Bun.build({
  entrypoints: [resolve(root, "packages/cli/src/bin.ts")],
  compile: {
    outfile: resolve(root, outfile),
    ...(values.target ? { target: values.target as Bun.Build.CompileTarget } : {}),
  },
  plugins: [
    {
      name: "mcpos-ui-assets",
      setup(build) {
        build.onLoad({ filter: /[\\/]service[\\/]ui-assets\.ts$/ }, () => ({
          loader: "ts",
          contents: embedded,
        }));
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
console.log(`Built ${outfile} with ${assets.size} UI files embedded.`);
