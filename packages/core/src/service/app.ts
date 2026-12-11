import { timingSafeEqual } from "node:crypto";
import type { CatalogEntry } from "@mcpos/catalog-schema";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { VERSION } from "../constants.ts";
import { type HealthOptions, serverHealth } from "../health/index.ts";
import { LaunchError, planLaunch } from "../launcher/plan.ts";
import type { LogLine, RunsRepo } from "../store/runs.ts";
import type { SettingsRepo } from "../store/settings.ts";
import type { Vault } from "../vault/index.ts";
import { HttpError, jsonBody } from "./http.ts";
import { type ManageDeps, mountManagement } from "./manage.ts";
import { contentType, type LoginCodes, UI_HEADERS } from "./ui.ts";

export interface ServiceDeps {
  vault: Vault;
  /** The servers mcpOS manages in client configs. */
  installed: () => readonly string[];
  /** Tests replace these to control which process ids look alive. */
  health?: HealthOptions;
  settings: SettingsRepo;
  runs: RunsRepo;
  /** The catalogue as it stands now (bundled or refreshed). */
  entries: () => readonly CatalogEntry[];
  token: string;
  /** A warning from loading the catalogue, shown in the UI. */
  catalogWarning?: string | undefined;
  /** Client configs, doctor and tests: present in the real service. */
  manage?: ManageDeps;
  /** The web UI's files by URL path, and the codes `mcpos ui` signs in with. */
  ui?: { assets: ReadonlyMap<string, string>; codes: LoginCodes };
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function runId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1)
    throw new HttpError(400, "run id must be a positive integer");
  return id;
}

/**
 * The local mcpOS API. Bound to loopback by the server; every route except
 * /api/health needs the bearer token from the data directory. Secret values
 * go in through PUT and come out only from the launch route, which hands them
 * to `mcpos run`; nothing else returns or logs them.
 */
export function createApp(deps: ServiceDeps) {
  const app = new Hono();

  const entry = (id: string): CatalogEntry => {
    const found = deps.entries().find((e) => e.id === id);
    if (!found) throw new HttpError(404, `no server "${id}" in the catalogue`);
    return found;
  };

  app.onError((error, c) => {
    if (error instanceof HttpError) {
      return c.json({ error: error.message, ...error.extra }, error.status);
    }
    if (error instanceof HTTPException) {
      return c.json({ error: error.message || "request refused" }, error.status);
    }
    // Our own messages never carry secret values; anything else stays generic.
    console.error(`mcpOS service error: ${error.name}`);
    return c.json({ error: "internal error" }, 500);
  });

  app.use("*", async (c, next) => {
    const host = new URL(c.req.url).hostname;
    if (!LOOPBACK.has(host)) throw new HttpError(403, "mcpOS only answers on localhost");
    await next();
  });

  app.use("/api/*", bodyLimit({ maxSize: 64 * 1024 }));

  app.get("/api/health", (c) =>
    c.json({ ok: true, version: VERSION, keySource: deps.vault.keySource }),
  );

  // The UI trades a one-time code from `mcpos ui` for the token (see ui.ts).
  app.post("/api/ui/session", async (c) => {
    const { code } = await jsonBody(c.req);
    if (!deps.ui || typeof code !== "string" || !deps.ui.codes.redeem(code)) {
      throw new HttpError(
        401,
        'that sign-in link has expired or was already used; run "mcpos ui" again',
      );
    }
    return c.json({ token: deps.token });
  });

  app.use("/api/*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!given || !sameToken(given, deps.token)) {
      throw new HttpError(401, "missing or wrong API token");
    }
    await next();
  });

  // Secrets: names and dates only, never values.

  app.get("/api/servers/:id/secrets", (c) => {
    const server = entry(c.req.param("id"));
    const stored = new Map(deps.vault.list(server.id).map((s) => [s.key, s]));
    return c.json({
      serverId: server.id,
      secrets: server.secrets.map((s) => ({
        key: s.key,
        type: s.type,
        description: s.description,
        required: s.required,
        docs: s.docs ?? null,
        set: stored.has(s.key),
        updatedAt: stored.get(s.key)?.updatedAt ?? null,
        rotatedAt: stored.get(s.key)?.rotatedAt ?? null,
      })),
    });
  });

  const secretValue = async (c: { req: { json(): Promise<unknown> } }) => {
    const { value } = await jsonBody(c.req);
    if (typeof value !== "string" || value.length === 0) {
      throw new HttpError(400, "value must be a non-empty string");
    }
    return value;
  };

  const declaredSecret = (server: CatalogEntry, key: string) => {
    if (!server.secrets.some((s) => s.key === key)) {
      throw new HttpError(400, `${server.id} does not use a secret named ${key}`);
    }
  };

  app.put("/api/servers/:id/secrets/:key", async (c) => {
    const server = entry(c.req.param("id"));
    const key = c.req.param("key");
    declaredSecret(server, key);
    const status = await deps.vault.set(server.id, key, await secretValue(c));
    return c.json({ status });
  });

  app.post("/api/servers/:id/secrets/:key/rotate", async (c) => {
    const server = entry(c.req.param("id"));
    const key = c.req.param("key");
    declaredSecret(server, key);
    if (!deps.vault.has(server.id, key)) throw new HttpError(404, `${key} is not set`);
    await deps.vault.set(server.id, key, await secretValue(c), { rotate: true });
    return c.json({ status: "rotated" });
  });

  app.delete("/api/servers/:id/secrets/:key", (c) => {
    const server = entry(c.req.param("id"));
    const key = c.req.param("key");
    if (!deps.vault.delete(server.id, key)) throw new HttpError(404, `${key} is not set`);
    return c.body(null, 204);
  });

  app.post("/api/vault/rotate-key", async (c) => {
    const result = await deps.vault.rotateMasterKey();
    return c.json({ status: "rotated", secrets: result.secrets });
  });

  // Settings: plain values, shown in full.

  app.get("/api/servers/:id/settings", (c) => {
    const server = entry(c.req.param("id"));
    const stored = deps.settings.values(server.id);
    return c.json({
      serverId: server.id,
      settings: server.settings.map((s) => ({
        key: s.key,
        type: s.type,
        description: s.description,
        required: s.required,
        default: s.default ?? null,
        value: stored.get(s.key) ?? null,
      })),
    });
  });

  app.put("/api/servers/:id/settings/:key", async (c) => {
    const server = entry(c.req.param("id"));
    const key = c.req.param("key");
    const setting = server.settings.find((s) => s.key === key);
    if (!setting) throw new HttpError(400, `${server.id} has no setting named ${key}`);
    const { value } = await jsonBody(c.req);
    let stored: string;
    if (setting.type === "path-list") {
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        !value.every((v) => typeof v === "string")
      ) {
        throw new HttpError(400, `${key} takes a non-empty list of paths`);
      }
      stored = JSON.stringify(value);
    } else {
      if (typeof value !== "string" || value.length === 0) {
        throw new HttpError(400, "value must be a non-empty string");
      }
      stored = value;
    }
    deps.settings.set(server.id, key, stored);
    return c.json({ status: "saved" });
  });

  app.delete("/api/servers/:id/settings/:key", (c) => {
    const server = entry(c.req.param("id"));
    if (!deps.settings.unset(server.id, c.req.param("key"))) {
      throw new HttpError(404, `${c.req.param("key")} is not set`);
    }
    return c.body(null, 204);
  });

  // Launching and lifecycle reports from `mcpos run`.

  app.post("/api/servers/:id/launch", async (c) => {
    const server = entry(c.req.param("id"));
    let plan: ReturnType<typeof planLaunch>;
    try {
      plan = planLaunch(server, {
        settings: deps.settings.values(server.id),
        secrets: await deps.vault.reveal(server.id),
      });
    } catch (error) {
      if (error instanceof LaunchError) {
        throw new HttpError(409, error.message, { missing: error.missing });
      }
      throw error;
    }
    const run = deps.runs.create(server.id, [plan.command, ...plan.args].join(" "));
    return c.json({ runId: run.id, ...plan });
  });

  const knownRun = (raw: string) => {
    const id = runId(raw);
    if (!deps.runs.get(id)) throw new HttpError(404, `no run ${id}`);
    return id;
  };

  app.post("/api/runs/:run/started", async (c) => {
    const id = knownRun(c.req.param("run"));
    const { pid, host } = await jsonBody(c.req);
    if (typeof pid !== "number" || !Number.isInteger(pid)) {
      throw new HttpError(400, "pid must be an integer");
    }
    deps.runs.started(id, pid, typeof host === "string" ? host.slice(0, 255) : null);
    return c.body(null, 204);
  });

  app.post("/api/runs/:run/logs", async (c) => {
    const id = knownRun(c.req.param("run"));
    const { lines } = await jsonBody(c.req);
    if (!Array.isArray(lines)) throw new HttpError(400, "lines must be a list");
    const clean: LogLine[] = [];
    for (const raw of lines.slice(0, 500)) {
      const l = raw as Partial<LogLine>;
      if ((l.stream === "stderr" || l.stream === "event") && typeof l.line === "string") {
        clean.push({
          stream: l.stream,
          line: l.line,
          ...(typeof l.at === "string" ? { at: l.at } : {}),
        });
      }
    }
    deps.runs.appendLogs(id, clean);
    return c.body(null, 204);
  });

  app.post("/api/runs/:run/exit", async (c) => {
    const id = knownRun(c.req.param("run"));
    const body = await jsonBody(c.req);
    const exitCode = typeof body.exitCode === "number" ? body.exitCode : null;
    const signal = typeof body.signal === "string" ? body.signal : null;
    const error = typeof body.error === "string" ? body.error.slice(0, 1000) : null;
    deps.runs.finished(id, { exitCode, signal, error, stopped: body.stopped === true });
    return c.body(null, 204);
  });

  app.get("/api/status", (c) => {
    const server = c.req.query("server");
    if (server) entry(server);
    return c.json({
      servers: serverHealth(deps.runs, deps.installed(), {
        ...deps.health,
        ...(server ? { only: server } : {}),
      }),
    });
  });

  app.get("/api/runs", (c) => {
    const server = c.req.query("server");
    const limit = Math.min(Number(c.req.query("limit") ?? 20) || 20, 200);
    return c.json({ runs: deps.runs.list({ ...(server ? { serverId: server } : {}), limit }) });
  });

  app.get("/api/logs", (c) => {
    const server = c.req.query("server");
    const run = c.req.query("run");
    const limit = Math.min(Number(c.req.query("limit") ?? 200) || 200, 1000);
    return c.json({
      logs: deps.runs.logs({
        ...(server ? { serverId: server } : {}),
        ...(run ? { runId: runId(run) } : {}),
        limit,
      }),
    });
  });

  app.post("/api/ui/code", (c) => {
    if (!deps.ui) throw new HttpError(404, "this service has no web UI");
    return c.json({ code: deps.ui.codes.issue() });
  });

  app.get("/api/catalog", (c) =>
    c.json({
      entries: deps.entries(),
      installed: deps.installed(),
      warning: deps.catalogWarning ?? null,
    }),
  );

  if (deps.manage) mountManagement(app, deps.manage);

  // The web UI. Its files are public; every API call it makes carries the token.
  app.get("*", (c, next) => {
    const path = new URL(c.req.url).pathname;
    if (path.startsWith("/api/") || !deps.ui) return next();
    const file = deps.ui.assets.get(path === "/" ? "/index.html" : path);
    if (!file) {
      if (deps.ui.assets.size === 0 && path === "/") {
        return c.text(
          'The mcpOS web UI is not built. Run "bun run build:ui" in the repository, or use a release binary.',
          404,
        );
      }
      return next();
    }
    const headers = { ...UI_HEADERS, "Content-Type": contentType(file) };
    // Hashed asset names never change content, so they can be kept; the page itself cannot.
    const cache = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-store";
    return new Response(Bun.file(file), { headers: { ...headers, "Cache-Control": cache } });
  });

  app.notFound((c) => c.json({ error: "not found" }, 404));

  return app;
}
