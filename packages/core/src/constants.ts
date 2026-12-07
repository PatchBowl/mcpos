/** The mcpOS release this build belongs to. Bumped by the release workflow. */
export const VERSION = "0.0.0";

export const PRODUCT_NAME = "mcpOS";

/** The local service binds to loopback only. Never 0.0.0.0. */
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 7337;

/** Client config entries mcpOS owns carry this key prefix; nothing else is touched. */
export const OWNED_ENTRY_PREFIX = "mcpos-";
