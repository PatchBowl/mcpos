import { describe, expect, it } from "vitest";
import { openStore } from "../store/index.ts";
import {
  decodeKey,
  encodeKey,
  envKeyProvider,
  generateRawKey,
  importKey,
  keychainKeyProvider,
  keychainName,
  memoryKeyProvider,
  open,
  seal,
  Vault,
  VaultKeyError,
} from "./index.ts";

describe("crypto", () => {
  it("round-trips a value", async () => {
    const key = await importKey(generateRawKey());
    const sealed = await seal(key, "s3cret value", "secret:a:B");
    expect(await open(key, sealed, "secret:a:B")).toBe("s3cret value");
  });

  it("uses a fresh IV every time", async () => {
    const key = await importKey(generateRawKey());
    const one = await seal(key, "same", "aad");
    const two = await seal(key, "same", "aad");
    expect(Buffer.from(one.iv).equals(Buffer.from(two.iv))).toBe(false);
    expect(Buffer.from(one.ciphertext).equals(Buffer.from(two.ciphertext))).toBe(false);
  });

  it("refuses a ciphertext moved to another slot", async () => {
    const key = await importKey(generateRawKey());
    const sealed = await seal(key, "value", "secret:github:TOKEN");
    await expect(open(key, sealed, "secret:gitlab:TOKEN")).rejects.toThrow();
  });

  it("refuses a different key", async () => {
    const sealed = await seal(await importKey(generateRawKey()), "value", "aad");
    await expect(open(await importKey(generateRawKey()), sealed, "aad")).rejects.toThrow();
  });

  it("decodes keys as base64, base64url or hex", () => {
    const raw = generateRawKey();
    expect(decodeKey(encodeKey(raw))).toEqual(raw);
    expect(decodeKey(Buffer.from(raw).toString("base64url"))).toEqual(raw);
    expect(decodeKey(Buffer.from(raw).toString("hex"))).toEqual(raw);
    expect(() => decodeKey("too-short")).toThrow(/generate-key/);
    expect(() => decodeKey(Buffer.alloc(16).toString("base64"))).toThrow();
  });
});

describe("Vault", () => {
  const fresh = async () => {
    const store = openStore(":memory:");
    const provider = memoryKeyProvider();
    return { store, provider, vault: await Vault.open(store, provider) };
  };

  it("creates a master key on first open", async () => {
    const { provider } = await fresh();
    expect((await provider.load())?.byteLength).toBe(32);
  });

  it("stores ciphertext, never the plaintext", async () => {
    const { store, vault } = await fresh();
    await vault.set("github", "TOKEN", "ghp_supersecretvalue");
    const raw = store.sqlite.query("SELECT * FROM secrets").all();
    expect(JSON.stringify(raw)).not.toContain("supersecret");
    const bytes = store.sqlite.serialize();
    expect(Buffer.from(bytes).includes("ghp_supersecretvalue")).toBe(false);
  });

  it("lists names and dates only", async () => {
    const { vault } = await fresh();
    await vault.set("github", "TOKEN", "ghp_value");
    const list = vault.list("github");
    expect(list.map((s) => s.key)).toEqual(["TOKEN"]);
    expect(JSON.stringify(list)).not.toContain("ghp_value");
  });

  it("reveals values only for the server asked for", async () => {
    const { vault } = await fresh();
    await vault.set("github", "TOKEN", "a-token");
    await vault.set("gitlab", "TOKEN", "b-token");
    expect([...(await vault.reveal("github"))]).toEqual([["TOKEN", "a-token"]]);
  });

  it("replaces, rotates and deletes", async () => {
    const { vault } = await fresh();
    expect(await vault.set("s", "K", "one")).toBe("created");
    expect(await vault.set("s", "K", "two")).toBe("updated");
    expect(vault.list("s")[0]?.rotatedAt).toBeNull();
    await vault.set("s", "K", "three", { rotate: true });
    expect(vault.list("s")[0]?.rotatedAt).not.toBeNull();
    expect((await vault.reveal("s")).get("K")).toBe("three");
    expect(vault.delete("s", "K")).toBe(true);
    expect(vault.delete("s", "K")).toBe(false);
    await expect(vault.set("s", "K", "x", { rotate: true })).rejects.toThrow(/not set/);
    await expect(vault.set("s", "K", "")).rejects.toThrow(/empty/);
  });

  it("reopens with the same key", async () => {
    const { store, provider, vault } = await fresh();
    await vault.set("s", "K", "kept");
    const again = await Vault.open(store, provider);
    expect((await again.reveal("s")).get("K")).toBe("kept");
  });

  it("fails closed when the key is wrong", async () => {
    const { store } = await fresh();
    await expect(Vault.open(store, memoryKeyProvider(generateRawKey()))).rejects.toThrow(
      VaultKeyError,
    );
    const env = envKeyProvider(encodeKey(generateRawKey()));
    await expect(Vault.open(store, env)).rejects.toThrow(/MCPOS_MASTER_KEY does not match/);
  });

  it("fails closed instead of making a new key when an existing vault lost its key", async () => {
    const { store } = await fresh();
    const empty = memoryKeyProvider();
    await expect(Vault.open(store, empty)).rejects.toThrow(/missing/);
    expect(await empty.load()).toBeUndefined();
  });

  it("re-encrypts everything under a new master key", async () => {
    const { store, provider, vault } = await fresh();
    await vault.set("a", "K1", "v1");
    await vault.set("b", "K2", "v2");
    const before = await provider.load();
    expect(await vault.rotateMasterKey()).toEqual({ secrets: 2 });
    const after = await provider.load();
    expect(after).not.toEqual(before);
    expect((await vault.reveal("b")).get("K2")).toBe("v2");
    const reopened = await Vault.open(store, memoryKeyProvider(after));
    expect((await reopened.reveal("a")).get("K1")).toBe("v1");
    await expect(Vault.open(store, memoryKeyProvider(before))).rejects.toThrow(VaultKeyError);
  });

  it("keeps the old key and data when storing the new key fails", async () => {
    const store = openStore(":memory:");
    const inner = memoryKeyProvider();
    let failNext = false;
    const flaky = {
      kind: "keychain" as const,
      load: inner.load,
      store: async (raw: Uint8Array) => {
        if (failNext) throw new Error("keychain locked");
        await inner.store(raw);
      },
    };
    const vault = await Vault.open(store, flaky);
    await vault.set("a", "K", "v");
    failNext = true;
    await expect(vault.rotateMasterKey()).rejects.toThrow(/keychain locked/);
    const reopened = await Vault.open(store, inner);
    expect((await reopened.reveal("a")).get("K")).toBe("v");
  });

  it("will not rotate a key that lives in MCPOS_MASTER_KEY", async () => {
    const store = openStore(":memory:");
    const vault = await Vault.open(store, envKeyProvider(encodeKey(generateRawKey())));
    await expect(vault.rotateMasterKey()).rejects.toThrow(/OS keychain/);
  });
});

describe("keychain provider", () => {
  it("keeps one entry per data directory", () => {
    expect(keychainName("/a")).not.toBe(keychainName("/b"));
    expect(keychainName("/a")).toMatch(/^master-key-[0-9a-f]{16}$/);
  });

  it("stores and loads through the OS secrets API", async () => {
    const saved = new Map<string, string>();
    const api = {
      get: async ({ service, name }: { service: string; name: string }) =>
        saved.get(`${service}/${name}`) ?? null,
      set: async ({ service, name, value }: { service: string; name: string; value: string }) => {
        saved.set(`${service}/${name}`, value);
      },
    };
    const provider = keychainKeyProvider("/data", api);
    expect(await provider.load()).toBeUndefined();
    const raw = generateRawKey();
    await provider.store(raw);
    expect(await provider.load()).toEqual(raw);
    expect([...saved.keys()]).toEqual([`mcpOS/${keychainName("/data")}`]);
  });

  it("explains how to use MCPOS_MASTER_KEY when there is no keychain", async () => {
    const api = {
      get: async () => {
        throw new Error("no secret service");
      },
      set: async () => undefined,
    };
    await expect(keychainKeyProvider("/d", api).load()).rejects.toThrow(/MCPOS_MASTER_KEY/);
  });
});

describe("Vault concurrency", () => {
  it("never mixes a write into a key rotation", async () => {
    const store = openStore(":memory:");
    const provider = memoryKeyProvider();
    const vault = await Vault.open(store, provider);
    await vault.set("a", "K", "before");
    const work = [
      vault.rotateMasterKey(),
      vault.set("a", "K2", "during"),
      vault.reveal("a"),
      vault.rotateMasterKey(),
    ];
    await Promise.all(work);
    const reopened = await Vault.open(store, memoryKeyProvider(await provider.load()));
    expect(Object.fromEntries(await reopened.reveal("a"))).toEqual({ K: "before", K2: "during" });
  });
});
