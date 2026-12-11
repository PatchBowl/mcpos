import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The sign-in logic runs in a browser; these stand in for the parts it uses.
function browser(hash: string) {
  const store = new Map<string, string>();
  const events = new EventTarget();
  const location = { hash, pathname: "/" };
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  vi.stubGlobal("history", {
    replaceState: (_: unknown, __: string, url: string) => {
      location.hash = url.slice(url.indexOf("#"));
    },
  });
  vi.stubGlobal("window", {
    location,
    dispatchEvent: (e: Event) => events.dispatchEvent(e),
  });
  return { store, location, events };
}

async function freshApi() {
  vi.resetModules();
  return import("./api.ts");
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const { code } = JSON.parse(init.body) as { code: string };
      return code === "good-code"
        ? new Response(JSON.stringify({ token: "tok" }), { status: 200 })
        : new Response(JSON.stringify({ error: "that sign-in link has expired" }), { status: 401 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("signInFromUrl", () => {
  it("trades the code for the token and clears it from the address bar", async () => {
    const { store, location } = browser("#code=good-code");
    const api = await freshApi();
    expect(await api.signInFromUrl()).toBe("signed-in");
    expect(location.hash).toBe("#/");
    expect(store.get("mcpos.token")).toBe("tok");
    expect(api.hasToken()).toBe(true);
  });

  it("lets a second caller wait for the same exchange (React's double effect)", async () => {
    browser("#code=good-code");
    const api = await freshApi();
    const [first, second] = await Promise.all([api.signInFromUrl(), api.signInFromUrl()]);
    expect([first, second]).toEqual(["signed-in", "signed-in"]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reports an expired code", async () => {
    browser("#code=old-code");
    const api = await freshApi();
    expect(await api.signInFromUrl()).toBe("that sign-in link has expired");
    expect(api.hasToken()).toBe(false);
  });

  it("does nothing without a code", async () => {
    browser("#/catalogue");
    const api = await freshApi();
    expect(await api.signInFromUrl()).toBe("no-code");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("api calls", () => {
  it("send the token as a bearer header and sign out on 401", async () => {
    const { store, events } = browser("");
    store.set("mcpos.token", "tok");
    const signedOut = vi.fn();
    const api = await freshApi();
    events.addEventListener(api.SIGNED_OUT, signedOut);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "missing or wrong API token" }), { status: 401 }),
      ),
    );
    await expect(api.api.status()).rejects.toThrow("missing or wrong API token");
    const [, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(init.headers).toMatchObject({ Authorization: "Bearer tok" });
    expect(store.has("mcpos.token")).toBe(false);
    expect(signedOut).toHaveBeenCalledOnce();
  });

  it("explain a service that is not answering", async () => {
    browser("");
    const api = await freshApi();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    await expect(api.api.catalog()).rejects.toThrow('Is "mcpos serve" still running?');
  });
});
