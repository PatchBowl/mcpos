import { z } from "zod";

/**
 * The shape of one catalogue entry, as documented in catalog/README.md.
 *
 * M0 checks the fields the README already promises. M1 tightens it: a required
 * pinned `source.version` and a published JSON Schema generated from this file.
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

/** File names a server repository may use to describe itself to mcpOS. */
export const ENTRY_FILE_NAMES = ["mcpos.yaml", "patchbowl.yaml"] as const;

const kebab = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const envKey = /^[A-Z][A-Z0-9_]*$/;
const githubRepo = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

const nonEmpty = z.string().trim().min(1);

const versioned = {
  version: nonEmpty.optional(),
};

export const sourceSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("npm"), package: nonEmpty, ...versioned }),
  z.strictObject({ type: z.literal("pypi"), package: nonEmpty, ...versioned }),
  z.strictObject({ type: z.literal("docker"), package: nonEmpty, ...versioned }),
  z.strictObject({
    type: z.literal("github"),
    repo: z.string().regex(githubRepo, "must look like owner/repo"),
    package: nonEmpty.optional(),
    ...versioned,
  }),
]);

export const runtimeSchema = z.strictObject({
  command: nonEmpty,
  args: z.array(z.string()).default([]),
});

export const secretSchema = z.strictObject({
  key: z.string().regex(envKey, "must be an UPPER_SNAKE_CASE environment variable name"),
  description: nonEmpty,
  required: z.boolean().default(true),
});

export const catalogEntrySchema = z
  .strictObject({
    id: z.string().regex(kebab, "must be a kebab-case slug"),
    name: nonEmpty,
    description: nonEmpty.max(400),
    category: z.enum(CATEGORIES),
    source: sourceSchema,
    runtime: runtimeSchema,
    license: z.string().regex(/^[A-Za-z0-9.+()\- ]+$/, "must be an SPDX licence identifier"),
    homepage: z.url({ protocol: /^https?$/ }).optional(),
    maintainer: z
      .string()
      .regex(/^@[A-Za-z0-9-]+$/, "must be a GitHub handle like @owner")
      .optional(),
    secrets: z.array(secretSchema).default([]),
    tags: z.array(z.string().regex(kebab, "tags must be kebab-case")).default([]),
    verified: z.boolean().default(false),
  })
  .superRefine((entry, ctx) => {
    const seen = new Set<string>();
    entry.secrets.forEach((secret, index) => {
      if (seen.has(secret.key)) {
        ctx.addIssue({
          code: "custom",
          path: ["secrets", index, "key"],
          message: `duplicate secret key ${secret.key}`,
        });
      }
      seen.add(secret.key);
    });
  });

export type CatalogEntry = z.infer<typeof catalogEntrySchema>;
export type CatalogEntryInput = z.input<typeof catalogEntrySchema>;
export type Category = (typeof CATEGORIES)[number];
export type SourceType = (typeof SOURCE_TYPES)[number];
