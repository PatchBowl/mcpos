import type { CatalogEntry } from "./schema.ts";

/**
 * Checks that a catalogue entry's pinned package exists on its registry.
 * Network access is injected so tests never leave the machine.
 */

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface RegistryCheck {
  id: string;
  ok: boolean;
  url: string;
  message: string;
}

export interface CheckOptions {
  fetch?: Fetch;
  /** Sent to api.github.com for `github` sources, to lift the anonymous rate limit. */
  githubToken?: string;
  /** Attempts per request when the registry is unreachable or answers 429/5xx. */
  attempts?: number;
  /** Milliseconds before the first retry; doubles each time. */
  retryDelayMs?: number;
}

const OCI_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(url: string, init: RequestInit, options: CheckOptions): Promise<Response> {
  const fetchImpl = options.fetch ?? fetch;
  const attempts = options.attempts ?? 3;
  let delay = options.retryDelayMs ?? 500;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetchImpl(url, init);
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt === attempts) return response;
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;
    }
    await sleep(delay);
    delay *= 2;
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Splits `ghcr.io/github/github-mcp-server` into registry host and repository path. */
export function parseImage(image: string): { host: string; repository: string } {
  const [first, ...rest] = image.split("/");
  const hasHost =
    rest.length > 0 &&
    first !== undefined &&
    (first.includes(".") || first.includes(":") || first === "localhost");
  if (hasHost) return { host: first, repository: rest.join("/") };
  const repository = rest.length === 0 ? `library/${image}` : image;
  return { host: "registry-1.docker.io", repository };
}

/** Reads `Bearer realm="...",service="...",scope="..."` from a 401 response. */
export function parseBearerChallenge(header: string | null): Record<string, string> | undefined {
  if (!header || !/^bearer\s/i.test(header)) return undefined;
  const params: Record<string, string> = {};
  for (const match of header.slice(7).matchAll(/(\w+)="([^"]*)"/g)) {
    if (match[1] && match[2] !== undefined) params[match[1]] = match[2];
  }
  return params.realm ? params : undefined;
}

async function dockerManifestStatus(
  image: string,
  reference: string,
  options: CheckOptions,
): Promise<{ status: number; url: string }> {
  const { host, repository } = parseImage(image);
  const url = `https://${host}/v2/${repository}/manifests/${reference}`;
  const headers: Record<string, string> = { Accept: OCI_ACCEPT };
  let response = await request(url, { method: "HEAD", headers }, options);

  if (response.status === 401) {
    const challenge = parseBearerChallenge(response.headers.get("www-authenticate"));
    if (!challenge?.realm) return { status: 401, url };
    const tokenUrl = new URL(challenge.realm);
    if (challenge.service) tokenUrl.searchParams.set("service", challenge.service);
    tokenUrl.searchParams.set("scope", challenge.scope ?? `repository:${repository}:pull`);
    const tokenResponse = await request(tokenUrl.toString(), {}, options);
    if (!tokenResponse.ok) return { status: tokenResponse.status, url };
    const body = (await tokenResponse.json()) as { token?: string; access_token?: string };
    const token = body.token ?? body.access_token;
    if (!token) return { status: 401, url };
    headers.Authorization = `Bearer ${token}`;
    response = await request(url, { method: "HEAD", headers }, options);
  }
  return { status: response.status, url };
}

function npmUrl(name: string, version: string): string {
  const encoded = name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : name;
  return `https://registry.npmjs.org/${encoded}/${encodeURIComponent(version)}`;
}

function describe(status: number, what: string): string {
  if (status === 200) return `${what} found`;
  if (status === 404) return `${what} not found`;
  return `${what}: registry answered HTTP ${status}`;
}

/** Checks one entry. Never throws: network failures come back as `ok: false`. */
export async function checkEntryOnRegistry(
  entry: CatalogEntry,
  options: CheckOptions = {},
): Promise<RegistryCheck> {
  const { source } = entry;
  const version = source.version;
  const fail = (url: string, message: string) => ({ id: entry.id, ok: false, url, message });
  if (!version) return fail("", "no pinned version to check");

  try {
    switch (source.type) {
      case "npm": {
        const url = npmUrl(source.package, version);
        const { status } = await request(url, { headers: { Accept: "application/json" } }, options);
        const what = `npm ${source.package}@${version}`;
        return { id: entry.id, ok: status === 200, url, message: describe(status, what) };
      }
      case "pypi": {
        const url = `https://pypi.org/pypi/${encodeURIComponent(source.package)}/${encodeURIComponent(version)}/json`;
        const { status } = await request(url, {}, options);
        const what = `PyPI ${source.package}==${version}`;
        return { id: entry.id, ok: status === 200, url, message: describe(status, what) };
      }
      case "docker": {
        const { status, url } = await dockerManifestStatus(source.package, version, options);
        const what = `image ${source.package}:${version}`;
        return { id: entry.id, ok: status === 200, url, message: describe(status, what) };
      }
      case "github": {
        const url = `https://api.github.com/repos/${source.repo}/git/ref/tags/${encodeURIComponent(version)}`;
        const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
        if (options.githubToken) headers.Authorization = `Bearer ${options.githubToken}`;
        const { status } = await request(url, { headers }, options);
        const what = `tag ${version} in ${source.repo}`;
        return { id: entry.id, ok: status === 200, url, message: describe(status, what) };
      }
    }
  } catch (error) {
    return fail("", `could not reach the registry: ${(error as Error).message}`);
  }
}

/** Checks entries a few at a time, keeping the input order in the result. */
export async function checkCatalogOnRegistries(
  entries: readonly CatalogEntry[],
  options: CheckOptions & { concurrency?: number } = {},
): Promise<RegistryCheck[]> {
  const results: RegistryCheck[] = new Array(entries.length);
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const index = next++;
      const entry = entries[index];
      if (entry) results[index] = await checkEntryOnRegistry(entry, options);
    }
  };
  const lanes = Math.max(1, Math.min(options.concurrency ?? 6, entries.length));
  await Promise.all(Array.from({ length: lanes }, worker));
  return results;
}
