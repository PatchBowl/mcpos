import { z } from "zod";

/**
 * Catalogue entries and server manifests.
 *
 * Two schemas share one shape:
 * - `manifestSchema` is what a server repository ships as `mcpos.yaml` or
 *   `patchbowl.yaml` (the mcp-server-template writes the latter). The version
 *   and secret types may be left out, because the repository does not know
 *   which release the catalogue will pin.
 * - `catalogEntrySchema` is what `catalog/<id>.yaml` must satisfy: the version
 *   is pinned, every secret is typed, and the runtime must start exactly that
 *   pinned version.
 */

export const CATEGORIES = [
  "dev-tools",
  "data",
  "productivity",
  "web",
  "ai",
  "infra",
  "other",
] as const;

export const SOURCE_TYPES = ["npm", "pypi", "docker", "github"] as const;

/** What kind of value a secret holds. Drives the input shown in the UI and how it is masked. */
export const SECRET_TYPES = [
  "api-key",
  "token",
  "password",
  "connection-string",
  "oauth-client-id",
  "oauth-client-secret",
  "other",
] as const;

/** Non-secret inputs. `path-list` expands to one argument per path. */
export const SETTING_TYPES = ["string", "path", "path-list", "url"] as const;

/** File names a server repository may use to describe itself to mcpOS. */
export const ENTRY_FILE_NAMES = ["mcpos.yaml", "patchbowl.yaml"] as const;

const kebab = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const envKey = /^[A-Z][A-Z0-9_]*$/;
const githubRepo = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const version = /^[A-Za-z0-9][A-Za-z0-9._+-]*$|^sha256:[a-f0-9]{64}$/;

/** `${KEY}` inside a runtime argument, filled from a setting at launch. */
export const PLACEHOLDER = /\$\{([A-Z][A-Z0-9_]*)\}/g;

const nonEmpty = z.string().trim().min(1);
const httpUrl = z.url({ protocol: /^https?$/ });

function sourceSchemaFor(versionRequired: boolean) {
  const v = z
    .string()
    .regex(version, "must be an exact version or tag, not a range (no ^, ~, * or latest)")
    .refine((value) => value !== "latest", "must be an exact version, not latest")
    .refine(
      (value) => !value.split(".").some((part) => /^[xX*]$/.test(part)),
      "must be an exact version, not a wildcard like 1.x",
    );
  const pinned = { version: versionRequired ? v : v.optional() };
  return z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("npm"), package: nonEmpty, ...pinned }),
    z.strictObject({ type: z.literal("pypi"), package: nonEmpty, ...pinned }),
    z.strictObject({ type: z.literal("docker"), package: nonEmpty, ...pinned }),
    z.strictObject({
      type: z.literal("github"),
      repo: z.string().regex(githubRepo, "must look like owner/repo"),
      package: nonEmpty.optional(),
      ...pinned,
    }),
  ]);
}

export const runtimeSchema = z.strictObject({
  command: nonEmpty,
  args: z.array(z.string()).default([]),
});

function secretSchemaFor(typeRequired: boolean) {
  const type = z.enum(SECRET_TYPES);
  return z.strictObject({
    key: z.string().regex(envKey, "must be an UPPER_SNAKE_CASE environment variable name"),
    description: nonEmpty,
    type: typeRequired ? type : type.optional(),
    required: z.boolean().default(true),
    docs: httpUrl.optional(),
  });
}

export const settingSchema = z.strictObject({
  key: z.string().regex(envKey, "must be an UPPER_SNAKE_CASE name"),
  description: nonEmpty,
  type: z.enum(SETTING_TYPES).default("string"),
  required: z.boolean().default(false),
  default: z.string().optional(),
});

function entrySchemaFor(strict: boolean) {
  return z.strictObject({
    id: z.string().regex(kebab, "must be a kebab-case slug"),
    name: nonEmpty,
    description: nonEmpty.max(400),
    category: z.enum(CATEGORIES),
    source: sourceSchemaFor(strict),
    runtime: runtimeSchema,
    license: z.string().regex(/^[A-Za-z0-9.+()\- ]+$/, "must be an SPDX licence expression"),
    homepage: httpUrl.optional(),
    maintainer: z
      .string()
      .regex(/^@[A-Za-z0-9-]+$/, "must be a GitHub handle like @owner")
      .optional(),
    secrets: z.array(secretSchemaFor(strict)).default([]),
    settings: z.array(settingSchema).default([]),
    tags: z.array(z.string().regex(kebab, "tags must be kebab-case")).default([]),
    verified: z.boolean().default(false),
  });
}

type EntryShape = z.infer<ReturnType<typeof entrySchemaFor>>;

/** The argument a runtime must contain to start exactly the pinned version. */
export function pinnedArgs(source: EntryShape["source"]): string[] {
  if (!source.version) return [];
  switch (source.type) {
    case "npm":
      return [`${source.package}@${source.version}`];
    case "pypi":
      return [`${source.package}@${source.version}`, `${source.package}==${source.version}`];
    case "docker":
      return source.version.startsWith("sha256:")
        ? [`${source.package}@${source.version}`]
        : [`${source.package}:${source.version}`];
    case "github":
      return [];
  }
}

/** Keys referenced as `${KEY}` anywhere in an argument list. */
export function placeholdersIn(args: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const arg of args) {
    for (const match of arg.matchAll(PLACEHOLDER)) {
      if (match[1]) keys.add(match[1]);
    }
  }
  return [...keys];
}

function checkCommon(entry: EntryShape, ctx: z.RefinementCtx) {
  const seen = new Map<string, string>();
  const note = (list: "secrets" | "settings", index: number, key: string) => {
    const where = seen.get(key);
    if (where) {
      ctx.addIssue({
        code: "custom",
        path: [list, index, "key"],
        message: `key ${key} is already declared in ${where}`,
      });
    }
    seen.set(key, list);
  };
  entry.secrets.forEach((secret, index) => {
    note("secrets", index, secret.key);
  });
  entry.settings.forEach((setting, index) => {
    note("settings", index, setting.key);
  });

  const secretKeys = new Set(entry.secrets.map((s) => s.key));
  const settings = new Map(entry.settings.map((s) => [s.key, s]));

  entry.runtime.args.forEach((arg, index) => {
    for (const key of placeholdersIn([arg])) {
      if (secretKeys.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["runtime", "args", index],
          message: `secret ${key} must not appear in arguments; secrets reach the server only through its environment`,
        });
        continue;
      }
      const setting = settings.get(key);
      if (!setting) {
        ctx.addIssue({
          code: "custom",
          path: ["runtime", "args", index],
          message: `placeholder \${${key}} is not declared under settings`,
        });
        continue;
      }
      if (!setting.required && setting.default === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["runtime", "args", index],
          message: `setting ${key} is used in arguments, so it must be required or have a default`,
        });
      }
      if (setting.type === "path-list" && arg !== `\${${key}}`) {
        ctx.addIssue({
          code: "custom",
          path: ["runtime", "args", index],
          message: `path-list setting ${key} must be a whole argument on its own`,
        });
      }
    }
  });
}

function checkCatalog(entry: EntryShape, ctx: z.RefinementCtx) {
  const args = entry.runtime.args;
  const expected = pinnedArgs(entry.source);
  if (expected.length > 0 && !expected.some((pin) => args.includes(pin))) {
    ctx.addIssue({
      code: "custom",
      path: ["runtime", "args"],
      message: `runtime must start the pinned version: add ${expected.map((p) => `"${p}"`).join(" or ")} to args`,
    });
  }

  if (entry.source.type === "docker") {
    // A container only sees the variables passed with -e, so every secret and
    // every setting not used as an argument needs one.
    const used = new Set(placeholdersIn(args));
    const keys = [
      ...entry.secrets.map((s) => s.key),
      ...entry.settings.filter((s) => !used.has(s.key)).map((s) => s.key),
    ];
    for (const key of keys) {
      const passed = args.some(
        (arg, i) => (arg === "-e" || arg === "--env") && args[i + 1] === key,
      );
      if (!passed) {
        ctx.addIssue({
          code: "custom",
          path: ["runtime", "args"],
          message: `docker runtime must pass ${key} into the container with "-e", "${key}" (name only, never the value)`,
        });
      }
    }
  }
}

export const manifestSchema = entrySchemaFor(false).superRefine(checkCommon);

export const catalogEntrySchema = entrySchemaFor(true).superRefine((entry, ctx) => {
  checkCommon(entry, ctx);
  checkCatalog(entry, ctx);
});

export type Manifest = z.infer<typeof manifestSchema>;
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;
export type CatalogEntryInput = z.input<typeof catalogEntrySchema>;
export type Category = (typeof CATEGORIES)[number];
export type SourceType = (typeof SOURCE_TYPES)[number];
export type SecretType = (typeof SECRET_TYPES)[number];
export type SettingType = (typeof SETTING_TYPES)[number];

export const SCHEMA_ID =
  "https://raw.githubusercontent.com/PatchBowl/patchbowl-mcp/main/catalog/schema.json";

/** JSON Schema for editors and other tools. Cross-field rules live only in the Zod schema. */
export function catalogJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(entrySchemaFor(true), { io: "input", target: "draft-2020-12" });
  const { $schema, ...rest } = generated as Record<string, unknown>;
  return {
    $schema,
    $id: SCHEMA_ID,
    title: "mcpOS catalogue entry",
    description:
      "One MCP server in the mcpOS catalogue (catalog/<id>.yaml). The validator also checks that the runtime starts the pinned version, that secrets never appear in arguments, and that every placeholder in args names a declared setting.",
    ...rest,
  };
}
