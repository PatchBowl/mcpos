import { createHash } from "node:crypto";
import { decodeKey, encodeKey } from "./crypto.ts";

/**
 * Where the master key lives. The environment wins (servers, Docker, CI);
 * otherwise the OS keychain (macOS Keychain, Windows Credential Manager,
 * libsecret on Linux) through Bun.secrets. There is no plaintext key file.
 */
export interface KeyProvider {
  readonly kind: "env" | "keychain" | "memory";
  /** The stored key, or undefined if none has been created yet. */
  load(): Promise<Uint8Array | undefined>;
  /** Stores a key. Providers that cannot store (env) throw. */
  store(raw: Uint8Array): Promise<void>;
}

export const KEYCHAIN_SERVICE = "mcpOS";

/** One keychain entry per data directory, so separate installs never share a key. */
export function keychainName(dataDir: string): string {
  const digest = createHash("sha256").update(dataDir).digest("hex").slice(0, 16);
  return `master-key-${digest}`;
}

export function envKeyProvider(value: string): KeyProvider {
  return {
    kind: "env",
    load: async () => decodeKey(value),
    store: async () => {
      throw new Error(
        "the master key comes from MCPOS_MASTER_KEY, so mcpOS cannot replace it; change the variable yourself",
      );
    },
  };
}

interface SecretsApi {
  get(options: { service: string; name: string }): Promise<string | null>;
  set(options: { service: string; name: string; value: string }): Promise<void>;
}

export function keychainKeyProvider(dataDir: string, api?: SecretsApi): KeyProvider {
  const name = keychainName(dataDir);
  const secrets = (): SecretsApi => {
    const found = api ?? (globalThis as { Bun?: { secrets?: SecretsApi } }).Bun?.secrets;
    if (!found) throw new Error("the OS keychain is only reachable when mcpOS runs on Bun");
    return found;
  };
  const unavailable = (error: unknown) =>
    new Error(
      `the OS keychain is not available (${(error as Error).message}). On a server or in Docker, set MCPOS_MASTER_KEY instead; generate one with: mcpos secrets generate-key`,
    );
  return {
    kind: "keychain",
    async load() {
      let value: string | null;
      try {
        value = await secrets().get({ service: KEYCHAIN_SERVICE, name });
      } catch (error) {
        throw unavailable(error);
      }
      return value ? decodeKey(value) : undefined;
    },
    async store(raw) {
      try {
        await secrets().set({ service: KEYCHAIN_SERVICE, name, value: encodeKey(raw) });
      } catch (error) {
        throw unavailable(error);
      }
    },
  };
}

/** For tests and throwaway runs. */
export function memoryKeyProvider(initial?: Uint8Array): KeyProvider {
  let key = initial;
  return {
    kind: "memory",
    load: async () => key,
    store: async (raw) => {
      key = raw;
    },
  };
}

export function defaultKeyProvider(
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
): KeyProvider {
  const fromEnv = env.MCPOS_MASTER_KEY?.trim();
  return fromEnv ? envKeyProvider(fromEnv) : keychainKeyProvider(dataDir);
}
