import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { EMBEDDED_UI } from "./ui-assets.ts";

/**
 * One-time codes that let `mcpos ui` hand the browser the API token without
 * putting the token itself in a URL (and so in browser history). The CLI asks
 * for a code with the token, opens the UI with the code in the URL fragment,
 * and the page trades it for the token once. Codes live in memory for two
 * minutes.
 */
export class LoginCodes {
  private readonly codes = new Map<string, number>();

  constructor(
    private readonly ttlMs = 120_000,
    private readonly now: () => number = Date.now,
  ) {}

  issue(): string {
    const time = this.now();
    for (const [code, expires] of this.codes) if (expires <= time) this.codes.delete(code);
    // A handful is plenty; more would only mean something is asking in a loop.
    while (this.codes.size >= 20) this.codes.delete(this.codes.keys().next().value as string);
    const code = randomBytes(24).toString("base64url");
    this.codes.set(code, time + this.ttlMs);
    return code;
  }

  redeem(code: string): boolean {
    const expires = this.codes.get(code);
    this.codes.delete(code);
    return expires !== undefined && expires > this.now();
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

export const contentType = (path: string) =>
  TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";

/** Every file under a built UI folder, by the URL path it is served at. */
export function assetsFromDir(dir: string): Map<string, string> {
  const assets = new Map<string, string>();
  if (!existsSync(dir)) return assets;
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else assets.set(`/${relative(dir, path).split(sep).join("/")}`, path);
    }
  };
  walk(dir);
  return assets;
}

/**
 * The built web UI: embedded in the compiled binary by scripts/build.ts, or
 * read from packages/ui/dist when running from source. Empty when the UI has
 * not been built, in which case the service says how to build it.
 */
export function uiAssets(): Map<string, string> {
  if (EMBEDDED_UI) return new Map(Object.entries(EMBEDDED_UI));
  return assetsFromDir(resolve(import.meta.dirname, "../../../ui/dist"));
}

/**
 * Headers for every UI response. The page loads only its own files and talks
 * only to this service; it cannot be framed, so another site cannot overlay it.
 */
export const UI_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};
