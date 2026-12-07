import { type CatalogEntry, PLACEHOLDER } from "@mcpos/catalog-schema";

/**
 * Turns a catalogue entry plus stored settings and secrets into the exact
 * process to start. Pure, so every rule is tested without spawning anything.
 */

export interface LaunchPlan {
  command: string;
  args: string[];
  /** Variables this server gets on top of the launcher's own environment. */
  env: Record<string, string>;
}

export class LaunchError extends Error {
  constructor(
    message: string,
    readonly missing: { secrets: string[]; settings: string[] } = { secrets: [], settings: [] },
  ) {
    super(message);
  }
}

/** Stored form of a path-list setting: a JSON array of strings. */
export function parsePathList(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.every((v) => typeof v === "string")) return parsed;
  } catch {
    // Fall through: a single path stored as plain text.
  }
  return value.length > 0 ? [value] : [];
}

export function planLaunch(
  entry: CatalogEntry,
  stored: { settings: ReadonlyMap<string, string>; secrets: ReadonlyMap<string, string> },
): LaunchPlan {
  const missingSecrets = entry.secrets
    .filter((s) => s.required && !stored.secrets.get(s.key))
    .map((s) => s.key);

  const settingValue = new Map<string, string>();
  const missingSettings: string[] = [];
  for (const setting of entry.settings) {
    const value = stored.settings.get(setting.key) ?? setting.default;
    if (value !== undefined && value !== "") settingValue.set(setting.key, value);
    else if (setting.required) missingSettings.push(setting.key);
  }

  if (missingSecrets.length > 0 || missingSettings.length > 0) {
    const lines = [
      ...missingSecrets.map((k) => `  secret ${k}: mcpos secrets set ${entry.id} ${k}`),
      ...missingSettings.map((k) => `  setting ${k}: mcpos settings set ${entry.id} ${k} <value>`),
    ];
    throw new LaunchError(`${entry.name} cannot start until these are set:\n${lines.join("\n")}`, {
      secrets: missingSecrets,
      settings: missingSettings,
    });
  }

  const types = new Map(entry.settings.map((s) => [s.key, s.type]));
  const usedInArgs = new Set<string>();
  const args: string[] = [];
  for (const arg of entry.runtime.args) {
    const whole = /^\$\{([A-Z][A-Z0-9_]*)\}$/.exec(arg)?.[1];
    if (whole && types.get(whole) === "path-list") {
      usedInArgs.add(whole);
      args.push(...parsePathList(settingValue.get(whole) ?? ""));
      continue;
    }
    args.push(
      arg.replace(PLACEHOLDER, (_, key: string) => {
        usedInArgs.add(key);
        return settingValue.get(key) ?? "";
      }),
    );
  }

  const env: Record<string, string> = {};
  for (const [key, value] of settingValue) {
    if (!usedInArgs.has(key)) env[key] = value;
  }
  for (const secret of entry.secrets) {
    const value = stored.secrets.get(secret.key);
    if (value) env[secret.key] = value;
  }
  return { command: entry.runtime.command, args, env };
}

/**
 * The launcher's environment for the server: its own, minus mcpOS's
 * variables (the master key above all), plus the planned ones.
 */
export function childEnv(
  base: Record<string, string | undefined>,
  planned: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && !key.toUpperCase().startsWith("MCPOS_")) env[key] = value;
  }
  return { ...env, ...planned };
}

const REDACTED = "[redacted]";

/** Replaces any secret value that shows up in a log line. Short values are left alone. */
export function makeRedactor(values: Iterable<string>): (line: string) => string {
  const secrets = [...new Set(values)]
    .filter((v) => v.length >= 4)
    .sort((a, b) => b.length - a.length);
  if (secrets.length === 0) return (line) => line;
  return (line) => {
    let out = line;
    for (const secret of secrets) out = out.split(secret).join(REDACTED);
    return out;
  };
}
