import { and, asc, eq } from "drizzle-orm";
import type { Store } from "./index.ts";
import { settings } from "./schema.ts";

export interface SettingValue {
  key: string;
  value: string;
  updatedAt: string;
}

/** Non-secret per-server inputs, stored as plain text. path-list values are JSON arrays. */
export class SettingsRepo {
  constructor(private readonly store: Store) {}

  list(serverId: string): SettingValue[] {
    return this.store.db
      .select({ key: settings.key, value: settings.value, updatedAt: settings.updatedAt })
      .from(settings)
      .where(eq(settings.serverId, serverId))
      .orderBy(asc(settings.key))
      .all();
  }

  values(serverId: string): Map<string, string> {
    return new Map(this.list(serverId).map((s) => [s.key, s.value]));
  }

  set(serverId: string, key: string, value: string): void {
    const updatedAt = new Date().toISOString();
    this.store.db
      .insert(settings)
      .values({ serverId, key, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.serverId, settings.key], set: { value, updatedAt } })
      .run();
  }

  unset(serverId: string, key: string): boolean {
    const had = this.list(serverId).some((s) => s.key === key);
    if (had) {
      this.store.db
        .delete(settings)
        .where(and(eq(settings.serverId, serverId), eq(settings.key, key)))
        .run();
    }
    return had;
  }
}
