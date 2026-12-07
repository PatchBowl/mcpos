import { join } from "node:path";
import type { CatalogEntry } from "@mcpos/catalog-schema";
import { dataDir as defaultDataDir, type PathEnv } from "../paths.ts";
import type { Store } from "../store/index.ts";
import {
  ADAPTERS,
  type ClientAdapter,
  type ClientId,
  findAdapter,
  type Launch,
} from "./adapters.ts";
import { type Change, ConfigFormatError, type ConfigPlan, planConfig } from "./config.ts";
import { unifiedDiff } from "./diff.ts";
import { exists, readText, removeFile, writeAtomic, writeTarget } from "./files.ts";
import { type Backup, BackupsRepo, ClientChoicesRepo, InstalledRepo } from "./state.ts";

export class UnknownClientError extends Error {}
export class UnknownServerError extends Error {}

/** The file changed between reading it and writing it (the client saved it). */
class ConfigChangedError extends Error {}

export interface ClientStatus {
  id: ClientId;
  name: string;
  /** The client looks installed: its config file or settings folder exists. */
  detected: boolean;
  /** mcpOS writes to it on sync. Defaults to detected until the user chooses. */
  enabled: boolean;
  configPath: string;
  /** "custom" when the user picked the file, "found" when it exists, else "default". */
  pathSource: "custom" | "found" | "default";
}

export interface ClientResult {
  client: ClientId;
  name: string;
  path: string;
  status: "unchanged" | "planned" | "written" | "error";
  changes: Change[];
  /** A unified diff of the file, filled in for planned (dry run) results. */
  diff: string;
  backupId?: number;
  error?: string;
}

export interface RestoreResult {
  client: ClientId;
  name: string;
  path: string;
  status: "unchanged" | "planned" | "restored" | "error";
  /** The backup that was (or would be) put back. */
  from: Backup;
  diff: string;
  /** The copy of the file taken before restoring, so a restore can be undone too. */
  backupId?: number;
  error?: string;
}

export interface ClientManagerOptions {
  store: Store;
  dataDir: string;
  entries: () => readonly CatalogEntry[];
  pathEnv?: PathEnv;
  /** The executable client entries start. Defaults to this binary when compiled, else "mcpos". */
  command?: string;
}

function currentPathEnv(): PathEnv {
  return {
    platform: process.platform,
    home: process.env.HOME ?? process.env.USERPROFILE ?? "",
    env: process.env,
  };
}

/**
 * What client entries should run. A compiled mcpOS points at itself by full
 * path, because desktop apps start with a short PATH that often misses where
 * the binary lives. During development (`bun packages/cli/src/bin.ts`) the
 * entry falls back to `mcpos` on the PATH.
 */
export function launcherCommand(execPath: string = process.execPath): string {
  // Split on both separators: the path may be a Windows one read on any OS.
  const name = (execPath.split(/[\\/]/).pop() ?? "").toLowerCase();
  return name === "mcpos" || name === "mcpos.exe" ? execPath : "mcpos";
}

const display = (adapter: ClientAdapter) => ({ client: adapter.id, name: adapter.name });

/**
 * Keeps AI client configs in step with the servers mcpOS manages. Every write
 * follows the same steps: plan, back up, write atomically, read back to verify.
 * Only `mcpos-` entries are ever touched.
 */
export class ClientManager {
  readonly installed: InstalledRepo;
  readonly choices: ClientChoicesRepo;
  readonly backups: BackupsRepo;
  private readonly pathEnv: PathEnv;
  private readonly command: string;

  constructor(private readonly options: ClientManagerOptions) {
    this.installed = new InstalledRepo(options.store);
    this.choices = new ClientChoicesRepo(options.store);
    this.backups = new BackupsRepo(options.store, join(options.dataDir, "backups"));
    this.pathEnv = options.pathEnv ?? currentPathEnv();
    this.command = options.command ?? launcherCommand();
  }

  adapter(id: string): ClientAdapter {
    const adapter = findAdapter(id);
    if (!adapter) {
      throw new UnknownClientError(
        `unknown client "${id}". Known clients: ${ADAPTERS.map((a) => a.id).join(", ")}.`,
      );
    }
    return adapter;
  }

  status(): ClientStatus[] {
    return ADAPTERS.map((adapter) => this.statusOf(adapter));
  }

  statusOf(adapter: ClientAdapter): ClientStatus {
    const choice = this.choices.get(adapter.id);
    const candidates = adapter.configPaths(this.pathEnv);
    const found = candidates.find(exists);
    const detected = found !== undefined || adapter.markers(this.pathEnv).some(exists);
    const configPath = choice?.configPath ?? found ?? (candidates[0] as string);
    return {
      id: adapter.id,
      name: adapter.name,
      detected,
      enabled: choice ? choice.enabled : detected,
      configPath,
      pathSource: choice?.configPath ? "custom" : found ? "found" : "default",
    };
  }

  /** What `mcpos run <id>` looks like in a client config. */
  launch(serverId: string): Launch {
    const env: Record<string, string> = {};
    // A client starts `mcpos run` without the shell's variables, so a data
    // directory or port other than the default has to travel in the entry.
    const usual = defaultDataDir({
      ...this.pathEnv,
      env: { ...this.pathEnv.env, MCPOS_DATA_DIR: undefined },
    });
    if (this.options.dataDir !== usual) env.MCPOS_DATA_DIR = this.options.dataDir;
    const port = this.pathEnv.env.MCPOS_PORT?.trim();
    if (port) env.MCPOS_PORT = port;
    return {
      command: this.command,
      args: ["run", serverId],
      ...(Object.keys(env).length > 0 ? { env } : {}),
    };
  }

  private desired(serverIds: readonly string[]): Map<string, Launch> {
    return new Map(serverIds.map((id) => [id, this.launch(id)]));
  }

  private checkServers(serverIds: readonly string[]): void {
    const known = new Set(this.options.entries().map((e) => e.id));
    const unknown = serverIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new UnknownServerError(
        `not in the catalogue: ${unknown.join(", ")}. See "mcpos catalog list".`,
      );
    }
  }

  /** The clients a sync writes to: the ones named, or every enabled one. */
  private targets(clientIds?: readonly string[]): ClientStatus[] {
    if (clientIds && clientIds.length > 0) {
      return clientIds.map((id) => this.statusOf(this.adapter(id)));
    }
    return this.status().filter((s) => s.enabled);
  }

  private plan(adapter: ClientAdapter, path: string, serverIds: readonly string[]): ConfigPlan {
    const target = writeTarget(path);
    return planConfig(adapter, target, readText(target), this.desired(serverIds));
  }

  /** Backup, atomic write, read back. Puts the backup back if the read-back differs. */
  private async apply(
    adapter: ClientAdapter,
    plan: ConfigPlan,
    reason: Backup["reason"],
    batch: string,
  ): Promise<Backup> {
    const current = readText(plan.path);
    if (current !== plan.before) throw new ConfigChangedError();
    const backup = this.backups.create({
      clientId: adapter.id,
      configPath: plan.path,
      content: current,
      reason,
      batch,
    });
    if (plan.after === null) removeFile(plan.path);
    else await writeAtomic(plan.path, plan.after);
    if (readText(plan.path) !== plan.after) {
      if (current === null) removeFile(plan.path);
      else await writeAtomic(plan.path, current);
      throw new Error(`${plan.path} did not read back as written; the backup was put back`);
    }
    return backup;
  }

  private async syncOne(
    status: ClientStatus,
    serverIds: readonly string[],
    dryRun: boolean,
    batch: string,
  ): Promise<ClientResult> {
    const adapter = this.adapter(status.id);
    const base = { ...display(adapter), path: status.configPath, changes: [], diff: "" };
    if (!status.detected && status.pathSource !== "custom") {
      return {
        ...base,
        status: "error",
        error: `${adapter.name} was not found. If it keeps its config elsewhere, run "mcpos clients enable ${adapter.id} --path <file>".`,
      };
    }
    try {
      for (let attempt = 0; ; attempt++) {
        const plan = this.plan(adapter, status.configPath, serverIds);
        const result = { ...base, path: plan.path, changes: plan.changes };
        if (plan.changes.length === 0) return { ...result, status: "unchanged" };
        if (dryRun) {
          return {
            ...result,
            status: "planned",
            diff: unifiedDiff(plan.before ?? "", plan.after ?? "", plan.path),
          };
        }
        try {
          const backup = await this.apply(adapter, plan, "sync", batch);
          return { ...result, status: "written", backupId: backup.id };
        } catch (error) {
          // The client saved its file while we planned: plan again, once.
          if (!(error instanceof ConfigChangedError) || attempt > 0) throw error;
        }
      }
    } catch (error) {
      const message =
        error instanceof ConfigChangedError
          ? `${status.configPath} keeps changing; try again in a moment`
          : (error as Error).message;
      return { ...base, status: "error", error: message };
    }
  }

  /** Writes the installed servers into each enabled client (or the ones named). */
  async sync(
    options: { clients?: readonly string[]; dryRun?: boolean; servers?: readonly string[] } = {},
  ): Promise<ClientResult[]> {
    const serverIds = options.servers ?? this.installed.list();
    const batch = BackupsRepo.newBatch();
    const results: ClientResult[] = [];
    for (const status of this.targets(options.clients)) {
      results.push(await this.syncOne(status, serverIds, options.dryRun ?? false, batch));
    }
    return results;
  }

  async install(
    serverIds: readonly string[],
    options: { clients?: readonly string[]; dryRun?: boolean } = {},
  ): Promise<ClientResult[]> {
    this.checkServers(serverIds);
    const servers = [...new Set([...this.installed.list(), ...serverIds])];
    if (!options.dryRun) this.installed.add(serverIds);
    return this.sync({ ...options, servers });
  }

  async uninstall(
    serverIds: readonly string[],
    options: { clients?: readonly string[]; dryRun?: boolean } = {},
  ): Promise<ClientResult[]> {
    const current = this.installed.list();
    const missing = serverIds.filter((id) => !current.includes(id));
    if (missing.length > 0) throw new UnknownServerError(`not installed: ${missing.join(", ")}`);
    const servers = current.filter((id) => !serverIds.includes(id));
    if (!options.dryRun) this.installed.remove(serverIds);
    return this.sync({ ...options, servers });
  }

  /** Starts managing a client, optionally at a config file the user names. */
  enable(clientId: string, configPath?: string): ClientStatus {
    const adapter = this.adapter(clientId);
    const previous = this.choices.get(adapter.id);
    this.choices.set(adapter.id, {
      enabled: true,
      configPath: configPath ?? previous?.configPath ?? null,
    });
    return this.statusOf(adapter);
  }

  /** Stops managing a client and takes mcpOS's entries out of its config. */
  async disable(clientId: string, options: { dryRun?: boolean } = {}): Promise<ClientResult> {
    const adapter = this.adapter(clientId);
    const status = this.statusOf(adapter);
    const result =
      status.detected || status.pathSource === "custom"
        ? await this.syncOne(status, [], options.dryRun ?? false, BackupsRepo.newBatch())
        : {
            ...display(adapter),
            path: status.configPath,
            status: "unchanged" as const,
            changes: [],
            diff: "",
          };
    if (!options.dryRun && result.status !== "error") {
      this.choices.set(adapter.id, {
        enabled: false,
        configPath: this.choices.get(adapter.id)?.configPath ?? null,
      });
    }
    return result;
  }

  /**
   * Puts back config files from backups. With a backup id, that one; with a
   * client, its newest pre-sync backup; with neither, every backup the last
   * sync took, which undoes that sync. The file as it stands is backed up
   * first, so a restore can itself be undone.
   */
  async restore(
    options: { client?: string; backupId?: number; dryRun?: boolean } = {},
  ): Promise<RestoreResult[]> {
    let chosen: Backup[];
    if (options.backupId !== undefined) {
      const backup = this.backups.get(options.backupId);
      if (!backup) throw new Error(`no backup ${options.backupId}; see "mcpos restore --list"`);
      chosen = [backup];
    } else if (options.client) {
      const adapter = this.adapter(options.client);
      const backup = this.backups.latestSync(adapter.id);
      if (!backup) throw new Error(`mcpOS has no backup of ${adapter.name}'s config yet`);
      chosen = [backup];
    } else {
      const last = this.backups.latestSync();
      if (!last)
        throw new Error(
          "mcpOS has not changed any client config yet, so there is nothing to restore",
        );
      chosen = this.backups.inBatch(last.batch).filter((b) => b.reason === "sync");
    }

    const batch = BackupsRepo.newBatch();
    const results: RestoreResult[] = [];
    for (const from of chosen) {
      const adapter = this.adapter(from.clientId);
      const base = { ...display(adapter), path: from.configPath, from, diff: "" };
      try {
        const before = readText(from.configPath);
        const after = this.backups.content(from.id);
        if (before === after) {
          results.push({ ...base, status: "unchanged" });
          continue;
        }
        const diff = unifiedDiff(before ?? "", after ?? "", from.configPath);
        if (options.dryRun) {
          results.push({ ...base, status: "planned", diff });
          continue;
        }
        const plan: ConfigPlan = { path: from.configPath, before, after, changes: [] };
        const safety = await this.apply(adapter, plan, "restore", batch);
        results.push({ ...base, status: "restored", diff, backupId: safety.id });
      } catch (error) {
        results.push({ ...base, status: "error", error: (error as Error).message });
      }
    }
    return results;
  }
}

export { ConfigFormatError };
