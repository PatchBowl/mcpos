import { blob, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Keep in step with migrations.ts: the migrations create these tables. */

export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: blob("value", { mode: "buffer" }).notNull(),
});

export const secrets = sqliteTable(
  "secrets",
  {
    serverId: text("server_id").notNull(),
    key: text("key").notNull(),
    ciphertext: blob("ciphertext", { mode: "buffer" }).notNull(),
    iv: blob("iv", { mode: "buffer" }).notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    rotatedAt: text("rotated_at"),
  },
  (t) => [primaryKey({ columns: [t.serverId, t.key] })],
);

export const settings = sqliteTable(
  "settings",
  {
    serverId: text("server_id").notNull(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.serverId, t.key] })],
);

export const runs = sqliteTable("runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  serverId: text("server_id").notNull(),
  status: text("status", { enum: ["starting", "running", "exited", "failed"] }).notNull(),
  pid: integer("pid"),
  command: text("command").notNull(),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at"),
  exitCode: integer("exit_code"),
  signal: text("signal"),
  error: text("error"),
});

export const runLogs = sqliteTable("run_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  runId: integer("run_id")
    .notNull()
    .references(() => runs.id, { onDelete: "cascade" }),
  serverId: text("server_id").notNull(),
  at: text("at").notNull(),
  stream: text("stream", { enum: ["stderr", "event"] }).notNull(),
  line: text("line").notNull(),
});
