import { isDeepStrictEqual } from "node:util";
import {
  applyEdits,
  type FormattingOptions,
  type JSONPath,
  modify,
  type ParseError,
  parse,
  printParseErrorCode,
} from "jsonc-parser";
import { OWNED_ENTRY_PREFIX } from "../constants.ts";
import type { ClientAdapter, Launch } from "./adapters.ts";

/** The file cannot be read safely, so mcpOS leaves it alone. */
export class ConfigFormatError extends Error {}

export interface Change {
  kind: "add" | "update" | "remove";
  /** The key in the client's servers object, always `mcpos-<id>`. */
  key: string;
  serverId: string;
}

export interface ConfigPlan {
  /** The file that will be written: a symlinked config resolves to its target. */
  path: string;
  /** The file as read; null when it does not exist. */
  before: string | null;
  /** The file as it will be; null only when a restore removes a file mcpOS created. */
  after: string | null;
  changes: Change[];
}

const BOM = "﻿";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const ownedKey = (serverId: string) => `${OWNED_ENTRY_PREFIX}${serverId}`;
export const isOwnedKey = (key: string) => key.startsWith(OWNED_ENTRY_PREFIX);

function lineOf(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text[i] === "\n") line++;
  return line;
}

/** Parses a config file, comments and trailing commas allowed, as the clients do. */
export function parseConfig(
  text: string,
  adapter: ClientAdapter,
  path: string,
): { root: Json | undefined; servers: Json } {
  const body = text.startsWith(BOM) ? text.slice(1) : text;
  if (body.trim() === "") return { root: undefined, servers: {} };
  const errors: ParseError[] = [];
  const root: unknown = parse(body, errors, { allowTrailingComma: true, disallowComments: false });
  const first = errors[0];
  if (first) {
    throw new ConfigFormatError(
      `${path} is not valid JSON (${printParseErrorCode(first.error)} on line ${lineOf(body, first.offset)}). mcpOS will not edit it until it is fixed.`,
    );
  }
  if (!isObject(root)) {
    throw new ConfigFormatError(`${path} does not hold a JSON object; mcpOS will not edit it.`);
  }
  let servers: unknown = root;
  for (const key of adapter.serversPath) servers = isObject(servers) ? servers[key] : undefined;
  if (servers === undefined || servers === null) return { root, servers: {} };
  if (!isObject(servers)) {
    throw new ConfigFormatError(
      `"${adapter.serversPath.join(".")}" in ${path} is not an object; mcpOS will not edit it.`,
    );
  }
  return { root, servers };
}

/** Matches the file's own indentation and line endings, so an edit reads as the user's. */
export function formattingFor(text: string): FormattingOptions {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const indent = /^([ \t]+)\S/m.exec(text)?.[1];
  if (indent?.startsWith("\t")) return { insertSpaces: false, tabSize: 4, eol };
  const size = indent ? Math.min(Math.max(indent.length, 1), 8) : 2;
  return { insertSpaces: true, tabSize: size, eol };
}

/** The config with mcpOS's entries taken out: everything a sync must leave as it was. */
function withoutOwned(root: Json | undefined, adapter: ClientAdapter): Json {
  const copy: Json = structuredClone(root ?? {});
  let parent: Json = copy;
  const path = adapter.serversPath;
  for (let i = 0; i < path.length - 1; i++) {
    const next = parent[path[i] as string];
    if (!isObject(next)) return copy;
    parent = next;
  }
  const last = path[path.length - 1] as string;
  const servers = parent[last];
  if (servers === null) delete parent[last];
  if (!isObject(servers)) return copy;
  for (const key of Object.keys(servers)) if (isOwnedKey(key)) delete servers[key];
  if (Object.keys(servers).length === 0) delete parent[last];
  return copy;
}

/**
 * Works out the edits that bring a client's config in line with the servers
 * mcpOS manages. Only `mcpos-` entries are added, changed or removed; within
 * them only the keys mcpOS owns, so fields the client or the user added (tool
 * approvals, a disabled flag) survive. Comments and formatting are kept.
 */
export function planConfig(
  adapter: ClientAdapter,
  path: string,
  before: string | null,
  desired: ReadonlyMap<string, Launch>,
): ConfigPlan {
  const original = before ?? "";
  const bom = original.startsWith(BOM) ? BOM : "";
  const { root, servers } = parseConfig(original, adapter, path);
  const formattingOptions = formattingFor(original);
  let text = original.slice(bom.length);
  const edit = (at: JSONPath, value: unknown) => {
    text = applyEdits(text, modify(text, at, value, { formattingOptions }));
  };

  // A null servers value reads as empty, but nothing can be added inside null:
  // it becomes an empty object first.
  let serversNull =
    adapter.serversPath.reduce<unknown>(
      (node, key) => (isObject(node) ? node[key] : undefined),
      root,
    ) === null;
  const changes: Change[] = [];
  const owned = Object.keys(servers).filter(isOwnedKey).sort();
  for (const key of owned) {
    const serverId = key.slice(ownedKey("").length);
    if (desired.has(serverId)) continue;
    edit([...adapter.serversPath, key], undefined);
    changes.push({ kind: "remove", key, serverId });
  }

  for (const serverId of [...desired.keys()].sort()) {
    const key = ownedKey(serverId);
    const shape = adapter.entry(desired.get(serverId) as Launch);
    const current = servers[key];
    if (current === undefined) {
      if (serversNull) {
        edit([...adapter.serversPath], {});
        serversNull = false;
      }
      edit([...adapter.serversPath, key], { ...shape.managed, ...shape.initial });
      changes.push({ kind: "add", key, serverId });
    } else if (!isObject(current)) {
      edit([...adapter.serversPath, key], { ...shape.managed, ...shape.initial });
      changes.push({ kind: "update", key, serverId });
    } else {
      const drifted = Object.keys(shape.managed).filter(
        (field) => !isDeepStrictEqual(current[field], shape.managed[field]),
      );
      for (const field of drifted) edit([...adapter.serversPath, key, field], shape.managed[field]);
      if (drifted.length > 0) changes.push({ kind: "update", key, serverId });
    }
  }

  if (changes.length === 0) return { path, before, after: before, changes };

  const eol = formattingOptions.eol ?? "\n";
  if (original.trim() === "" && !text.endsWith(eol)) text += eol;
  const after = bom + text;

  // Belt and braces: whatever the edit library did, nothing but mcpOS's own
  // entries may differ, or the plan is refused.
  const parsedAfter = parseConfig(after, adapter, path);
  if (!isDeepStrictEqual(withoutOwned(root, adapter), withoutOwned(parsedAfter.root, adapter))) {
    throw new Error(`planned edit to ${path} would touch more than mcpOS's entries; refused`);
  }
  return { path, before, after, changes };
}
