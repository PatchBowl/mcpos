// Builds every release binary into dist/release, with SHA256SUMS.
//
//   bun run build:ui && bun scripts/release.ts --version 0.1.0
//
// The release workflow runs this on one Linux runner: Bun cross-compiles each
// platform, and gives the macOS binaries the ad-hoc signature Apple silicon
// needs to run them. x64 builds use Bun's baseline runtime, which runs on CPUs
// without AVX2 and under Rosetta.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compile } from "./build.ts";

/** Release file name, by Bun compile target. install.sh and install.ps1 use these names. */
export const TARGETS: Record<string, string> = {
  "bun-darwin-arm64": "mcpos-darwin-arm64",
  "bun-darwin-x64-baseline": "mcpos-darwin-x64",
  "bun-linux-arm64": "mcpos-linux-arm64",
  "bun-linux-x64-baseline": "mcpos-linux-x64",
  "bun-windows-x64-baseline": "mcpos-windows-x64.exe",
};

const { values } = parseArgs({
  options: {
    version: { type: "string" },
    out: { type: "string", default: "dist/release" },
  },
});
if (!values.version) {
  console.error("Usage: bun scripts/release.ts --version <x.y.z>");
  process.exit(2);
}

const out = resolve(import.meta.dir, "..", values.out);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const sums: string[] = [];
for (const [target, name] of Object.entries(TARGETS)) {
  const file = await compile({ outfile: join(out, name), target, version: values.version });
  const digest = createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
  // The format sha256sum -c and shasum -a 256 -c read.
  sums.push(`${digest}  ${basename(file)}`);
}
await writeFile(join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
console.log(`Wrote ${sums.length} binaries and SHA256SUMS to ${values.out}.`);
