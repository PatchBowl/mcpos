import type { Hono } from "hono";
import { type ClientManager, UnknownClientError, UnknownServerError } from "../clients/manager.ts";
import type { Check } from "../doctor/index.ts";
import type { ProbeResult } from "../launcher/probe.ts";
import { HttpError, jsonBody } from "./http.ts";

export interface ManageDeps {
  manager: ClientManager;
  doctor: () => Promise<Check[]>;
  probe: (serverId: string, timeoutMs: number) => Promise<ProbeResult>;
}

function idList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === "string")) {
    throw new HttpError(400, `${field} must be a non-empty list of ids`);
  }
  return [...new Set(value as string[])];
}

function optionalIds(value: unknown, field: string): string[] | undefined {
  return value === undefined || value === null ? undefined : idList(value, field);
}

/** Turns the client manager's own errors into answers the UI can show. */
async function managed<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof UnknownClientError) throw new HttpError(404, error.message);
    if (error instanceof UnknownServerError) throw new HttpError(400, error.message);
    if (error instanceof Error && /^no backup|has no backup/.test(error.message)) {
      throw new HttpError(404, error.message);
    }
    throw error;
  }
}

/**
 * What the web UI changes: installed servers, client configs and their
 * backups, plus doctor and the MCP handshake test. The CLI does the same work
 * in-process; both go through ClientManager, so the rules (only `mcpos-`
 * entries, backup first, verify after) are the same.
 */
export function mountManagement(app: Hono, deps: ManageDeps): void {
  const { manager } = deps;

  app.post("/api/installed", async (c) => {
    const body = await jsonBody(c.req);
    const ids = idList(body.ids, "ids");
    const results = await managed(() => manager.install(ids, { dryRun: body.dryRun === true }));
    return c.json({ installed: manager.installed.list(), results });
  });

  app.delete("/api/installed/:id", async (c) => {
    const id = c.req.param("id");
    const results = await managed(() =>
      manager.uninstall([id], { dryRun: c.req.query("dryRun") === "true" }),
    );
    return c.json({ installed: manager.installed.list(), results });
  });

  app.get("/api/clients", (c) => c.json({ clients: manager.status() }));

  app.post("/api/clients/sync", async (c) => {
    const body = await jsonBody(c.req);
    const clients = optionalIds(body.clients, "clients");
    const results = await managed(() =>
      manager.sync({ ...(clients ? { clients } : {}), dryRun: body.dryRun === true }),
    );
    return c.json({ results });
  });

  app.post("/api/clients/:id/enable", async (c) => {
    const body = await jsonBody(c.req);
    if (body.path !== undefined && body.path !== null && typeof body.path !== "string") {
      throw new HttpError(400, "path must be a string");
    }
    const path = typeof body.path === "string" && body.path.trim() ? body.path.trim() : undefined;
    const client = await managed(() => manager.enable(c.req.param("id"), path));
    return c.json({ client });
  });

  app.post("/api/clients/:id/disable", async (c) => {
    const body = await jsonBody(c.req);
    const result = await managed(() =>
      manager.disable(c.req.param("id"), { dryRun: body.dryRun === true }),
    );
    return c.json({ result });
  });

  app.get("/api/backups", (c) => {
    const client = c.req.query("client");
    return c.json({ backups: manager.backups.list(client || undefined) });
  });

  app.post("/api/restore", async (c) => {
    const body = await jsonBody(c.req);
    if (body.backupId !== undefined && !Number.isInteger(body.backupId)) {
      throw new HttpError(400, "backupId must be an integer");
    }
    if (body.client !== undefined && typeof body.client !== "string") {
      throw new HttpError(400, "client must be a client id");
    }
    const results = await managed(() =>
      manager.restore({
        ...(typeof body.backupId === "number" ? { backupId: body.backupId } : {}),
        ...(typeof body.client === "string" ? { client: body.client } : {}),
        dryRun: body.dryRun === true,
      }),
    );
    return c.json({ results });
  });

  app.get("/api/doctor", async (c) => c.json({ checks: await deps.doctor() }));

  app.post("/api/servers/:id/test", async (c) => {
    const body = await jsonBody(c.req);
    const seconds = body.timeoutSeconds ?? 60;
    if (typeof seconds !== "number" || !(seconds > 0) || seconds > 600) {
      throw new HttpError(400, "timeoutSeconds must be between 0 and 600");
    }
    return c.json(await deps.probe(c.req.param("id"), Math.round(seconds * 1000)));
  });
}
