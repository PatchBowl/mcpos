import { describe, expect, it } from "vitest";
import {
  checkCatalogOnRegistries,
  checkEntryOnRegistry,
  type Fetch,
  parseBearerChallenge,
  parseImage,
} from "./registry.ts";
import type { CatalogEntry } from "./schema.ts";

const entry = (id: string, source: CatalogEntry["source"]) => ({ id, source }) as CatalogEntry;

/** A fetch that answers from a table of URL to status, and records what it was asked. */
function fakeFetch(routes: Record<string, number | (() => Response)>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const route = routes[url];
    if (route === undefined) return new Response(null, { status: 404 });
    return typeof route === "number" ? new Response(null, { status: route }) : route();
  };
  return { fetch, calls };
}

const fast = { attempts: 3, retryDelayMs: 0 };

describe("npm and PyPI", () => {
  it("finds a scoped npm package at its version", async () => {
    const { fetch, calls } = fakeFetch({
      "https://registry.npmjs.org/@scope%2Fpkg/1.0.0": 200,
    });
    const result = await checkEntryOnRegistry(
      entry("a", { type: "npm", package: "@scope/pkg", version: "1.0.0" }),
      { fetch, ...fast },
    );
    expect(result).toMatchObject({ ok: true, message: "npm @scope/pkg@1.0.0 found" });
    expect(calls).toHaveLength(1);
  });

  it("reports a missing npm version", async () => {
    const { fetch } = fakeFetch({});
    const result = await checkEntryOnRegistry(
      entry("a", { type: "npm", package: "pkg", version: "9.9.9" }),
      { fetch, ...fast },
    );
    expect(result).toMatchObject({ ok: false, message: "npm pkg@9.9.9 not found" });
  });

  it("checks PyPI's per-version JSON", async () => {
    const { fetch } = fakeFetch({ "https://pypi.org/pypi/mcp-server-time/2026.1.1/json": 200 });
    const result = await checkEntryOnRegistry(
      entry("t", { type: "pypi", package: "mcp-server-time", version: "2026.1.1" }),
      { fetch, ...fast },
    );
    expect(result.ok).toBe(true);
  });
});

describe("retries", () => {
  it("retries a 503 and then succeeds", async () => {
    let n = 0;
    const fetch: Fetch = async () => new Response(null, { status: ++n < 3 ? 503 : 200 });
    const result = await checkEntryOnRegistry(
      entry("a", { type: "npm", package: "pkg", version: "1.0.0" }),
      { fetch, ...fast },
    );
    expect(result.ok).toBe(true);
    expect(n).toBe(3);
  });

  it("turns a network error into a failed check instead of throwing", async () => {
    const fetch: Fetch = async () => {
      throw new Error("ECONNRESET");
    };
    const result = await checkEntryOnRegistry(
      entry("a", { type: "npm", package: "pkg", version: "1.0.0" }),
      { fetch, ...fast },
    );
    expect(result).toMatchObject({ ok: false });
    expect(result.message).toContain("ECONNRESET");
  });
});

describe("container images", () => {
  it("splits registry host and repository", () => {
    expect(parseImage("ghcr.io/github/github-mcp-server")).toEqual({
      host: "ghcr.io",
      repository: "github/github-mcp-server",
    });
    expect(parseImage("mcp/time")).toEqual({
      host: "registry-1.docker.io",
      repository: "mcp/time",
    });
    expect(parseImage("alpine")).toEqual({
      host: "registry-1.docker.io",
      repository: "library/alpine",
    });
  });

  it("reads a bearer challenge", () => {
    expect(
      parseBearerChallenge(
        'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:a/b:pull"',
      ),
    ).toEqual({ realm: "https://ghcr.io/token", service: "ghcr.io", scope: "repository:a/b:pull" });
    expect(parseBearerChallenge('Basic realm="x"')).toBeUndefined();
    expect(parseBearerChallenge(null)).toBeUndefined();
  });

  it("gets an anonymous token when challenged, then checks the manifest", async () => {
    const manifest = "https://ghcr.io/v2/github/github-mcp-server/manifests/v1.0.0";
    let authorized = false;
    const fetch: Fetch = async (url, init) => {
      if (url.startsWith("https://ghcr.io/token?")) {
        expect(url).toContain("scope=repository%3Agithub%2Fgithub-mcp-server%3Apull");
        return Response.json({ token: "anon" });
      }
      if (url === manifest) {
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        if (auth === "Bearer anon") {
          authorized = true;
          return new Response(null, { status: 200 });
        }
        return new Response(null, {
          status: 401,
          headers: {
            "www-authenticate":
              'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:github/github-mcp-server:pull"',
          },
        });
      }
      return new Response(null, { status: 404 });
    };
    const result = await checkEntryOnRegistry(
      entry("github", {
        type: "docker",
        package: "ghcr.io/github/github-mcp-server",
        version: "v1.0.0",
      }),
      { fetch, ...fast },
    );
    expect(result).toMatchObject({ ok: true });
    expect(authorized).toBe(true);
  });
});

describe("GitHub tags", () => {
  it("sends the token when one is given", async () => {
    const { fetch, calls } = fakeFetch({
      "https://api.github.com/repos/a/b/git/ref/tags/v1": 200,
    });
    const result = await checkEntryOnRegistry(
      entry("b", { type: "github", repo: "a/b", version: "v1" }),
      { fetch, githubToken: "t", ...fast },
    );
    expect(result.ok).toBe(true);
    const headers = calls[0]?.init?.headers as Record<string, string> | undefined;
    expect(headers?.Authorization).toBe("Bearer t");
  });
});

describe("checkCatalogOnRegistries", () => {
  it("keeps the input order", async () => {
    const { fetch } = fakeFetch({
      "https://registry.npmjs.org/b/1.0.0": 200,
      "https://registry.npmjs.org/c/1.0.0": 200,
    });
    const results = await checkCatalogOnRegistries(
      ["a", "b", "c"].map((id) => entry(id, { type: "npm", package: id, version: "1.0.0" })),
      { fetch, concurrency: 2, ...fast },
    );
    expect(results.map((r) => [r.id, r.ok])).toEqual([
      ["a", false],
      ["b", true],
      ["c", true],
    ]);
  });
});
