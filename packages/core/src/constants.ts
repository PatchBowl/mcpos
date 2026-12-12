// Set by scripts/build.ts for a release, from the git tag.
declare const MCPOS_BUILD_VERSION: string | undefined;
/** The mcpOS release this build belongs to; "0.0.0" when running from source. */
export const VERSION: string =
  typeof MCPOS_BUILD_VERSION === "string" ? MCPOS_BUILD_VERSION : "0.0.0";

export const PRODUCT_NAME = "mcpOS";

/** The local service binds to loopback; only a container may set MCPOS_HOST=0.0.0.0. */
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 7337;

/** Client config entries mcpOS owns carry this key prefix; nothing else is touched. */
export const OWNED_ENTRY_PREFIX = "mcpos-";
