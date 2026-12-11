// Compiles the mcpos binary with the web UI inside it.
//
//   bun scripts/build.ts [--outfile dist/mcpos] [--target bun-linux-x64] [--version 0.1.0]
//
// Build the UI first (bun run build:ui). Every file in packages/ui/dist is
// embedded, and packages/core/src/service/ui-assets.ts is swapped for a module
// that maps each URL path to its embedded copy. --version sets what
// `mcpos --version` prints; without it a build says 0.0.0.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { assetsFromDir } from "../packages/core/src/service/ui.ts";

const root = resolve(import.meta.dir, "..");

export interface CompileOptions {
  outfile: string;
  target?: string | undefined;
  version?: string | undefined;
}

function embeddedUi(): { module: string; count: number } {
  const uiDist = resolve(root, "packages/ui/dist");
  if (!existsSync(resolve(uiDist, "index.html"))) {
    throw new Error('The web UI is not built: run "bun run build:ui" first.');
  }
  const assets = assetsFromDir(uiDist);
  const lines: string[] = [];
  const entries: string[] = [];
  [...assets].forEach(([urlPath, file], i) => {
    lines.push(`import a${i} from ${JSON.stringify(file)} with { type: "file" };`);
    entries.push(`  ${JSON.stringify(urlPath)}: a${i},`);
  });
  const module = `${lines.join("\n")}
export const EMBEDDED_UI: Readonly<Record<string, string>> | null = {
${entries.join("\n")}
};
`;
  return { module, count: assets.size };
}

/** Builds one binary and returns the path it wrote. */
export async function compile(options: CompileOptions): Promise<string> {
  if (options.version !== undefined && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(options.version)) {
    throw new Error(`--version must look like 1.2.3 or 1.2.3-rc.1, got "${options.version}"`);
  }
  const ui = embeddedUi();
  // Windows needs the .exe, as `bun build --compile` adds it; bash finds it as ./dist/mcpos.
  const windows = options.target
    ? options.target.includes("windows")
    : process.platform === "win32";
  const outfile =
    windows && !options.outfile.toLowerCase().endsWith(".exe")
      ? `${options.outfile}.exe`
      : options.outfile;

  const result = await Bun.build({
    entrypoints: [resolve(root, "packages/cli/src/bin.ts")],
    compile: {
      outfile: resolve(root, outfile),
      ...(options.target ? { target: options.target as Bun.Build.CompileTarget } : {}),
    },
    ...(options.version
      ? { define: { MCPOS_BUILD_VERSION: JSON.stringify(options.version) } }
      : {}),
    plugins: [
      {
        name: "mcpos-ui-assets",
        setup(build) {
          build.onLoad({ filter: /[\\/]service[\\/]ui-assets\.ts$/ }, () => ({
            loader: "ts",
            contents: ui.module,
          }));
        },
      },
    ],
  });
  if (!result.success) {
    throw new Error(`build failed:\n${result.logs.map(String).join("\n")}`);
  }
  console.log(`Built ${outfile} with ${ui.count} UI files embedded.`);
  return resolve(root, outfile);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      outfile: { type: "string", default: "dist/mcpos" },
      target: { type: "string" },
      version: { type: "string" },
    },
  });
  try {
    await compile({ outfile: values.outfile, target: values.target, version: values.version });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
