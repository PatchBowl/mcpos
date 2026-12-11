import { type FormEvent, useState } from "react";
import { api, type ClientResult, type ClientStatus, type RestoreResult } from "../api.ts";
import { Diff, Empty, Loading, Notice, PageHead, Pill, useAction, useLoad, when } from "../kit.tsx";
import { SyncResults } from "./SyncResults.tsx";

function syncLabel(client: ClientStatus, plan: ClientResult | undefined): string {
  if (!client.enabled) return "off";
  if (!plan) return "-";
  if (plan.status === "error") return "error";
  return plan.status === "planned" ? "out of sync" : "in sync";
}

function ClientRow(props: {
  client: ClientStatus;
  plan: ClientResult | undefined;
  busy: boolean;
  onSync: () => void;
  onToggle: (path?: string) => void;
}) {
  const { client, plan } = props;
  const [path, setPath] = useState("");
  const [choosing, setChoosing] = useState(false);
  const label = syncLabel(client, plan);

  const enableAt = (event: FormEvent) => {
    event.preventDefault();
    props.onToggle(path.trim() || undefined);
    setChoosing(false);
  };

  return (
    <li className="client">
      <div className="client-head">
        <h2>{client.name}</h2>
        <Pill label={label} />
        {!client.detected && client.pathSource !== "custom" ? (
          <span className="muted">not found on this computer</span>
        ) : null}
      </div>
      <p>
        <code>{client.configPath}</code>{" "}
        <span className="muted">
          {client.pathSource === "custom"
            ? "(chosen by you)"
            : client.pathSource === "found"
              ? ""
              : "(would be created)"}
        </span>
      </p>
      {plan?.error ? <p className="bad">{plan.error}</p> : null}
      {client.enabled && plan?.status === "planned" ? (
        <details open>
          <summary>
            What sync would change: {plan.changes.map((c) => `${c.kind} ${c.key}`).join(", ")}
          </summary>
          <Diff text={plan.diff} />
        </details>
      ) : null}
      <div className="card-actions">
        {client.enabled && plan?.status === "planned" ? (
          <button type="button" className="primary" disabled={props.busy} onClick={props.onSync}>
            Sync
          </button>
        ) : null}
        {client.enabled ? (
          <button
            type="button"
            className="quiet"
            disabled={props.busy}
            onClick={() => props.onToggle()}
          >
            Stop managing
          </button>
        ) : choosing ? (
          <form className="field-actions" onSubmit={enableAt}>
            <input
              type="text"
              aria-label={`${client.name} config file`}
              placeholder={client.configPath}
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            <button type="submit" className="primary" disabled={props.busy}>
              Manage
            </button>
            <button type="button" className="quiet" onClick={() => setChoosing(false)}>
              Cancel
            </button>
          </form>
        ) : (
          <button type="button" disabled={props.busy} onClick={() => setChoosing(true)}>
            Manage {client.name}
          </button>
        )}
      </div>
    </li>
  );
}

/** `stamp` changes after each sync, so the list shows the backup it just took. */
function Backups(props: { stamp: number }) {
  const backups = useLoad(() => api.backups(), [props.stamp]);
  const action = useAction();
  const [preview, setPreview] = useState<{ id: number; results: RestoreResult[] }>();
  const [restored, setRestored] = useState<RestoreResult[]>();
  const list = backups.data?.backups ?? [];

  return (
    <section aria-labelledby="backups-title">
      <h2 id="backups-title">Backups</h2>
      <p className="muted">
        mcpOS copies a config before every change it makes, and keeps the newest 20 per client.
        Restoring backs up the file as it is first, so a restore can be undone too.
      </p>
      {action.error ? <Notice tone="error">{action.error}</Notice> : null}
      {restored ? (
        <Notice tone="ok">
          Restored {restored.map((r) => r.name).join(", ")}. Restart those clients to pick it up.
        </Notice>
      ) : null}
      {backups.loading && !backups.data ? (
        <Loading what="backups" />
      ) : list.length === 0 ? (
        <Empty>No backups yet: mcpOS has not changed any config.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Client</th>
              <th scope="col">Taken</th>
              <th scope="col">Before</th>
              <th scope="col">File</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.slice(0, 30).map((b) => (
              <tr key={b.id}>
                <td>{b.id}</td>
                <td>{b.clientId}</td>
                <td>{when(b.createdAt)}</td>
                <td>{b.reason === "sync" ? "a sync" : "a restore"}</td>
                <td className="clip">
                  <code>{b.existed ? b.configPath : `${b.configPath} (did not exist)`}</code>
                </td>
                <td>
                  <button
                    type="button"
                    className="quiet"
                    disabled={action.busy !== undefined}
                    onClick={() =>
                      void action.run(`preview:${b.id}`, async () => {
                        setRestored(undefined);
                        const done = await api.restore({ backupId: b.id, dryRun: true });
                        setPreview({ id: b.id, results: done.results });
                      })
                    }
                  >
                    Restore…
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {preview ? (
        <section className="panel" aria-label={`Restore backup ${preview.id}`}>
          <div className="panel-head">
            <h2>Restore backup {preview.id}?</h2>
            <button type="button" className="quiet" onClick={() => setPreview(undefined)}>
              Cancel
            </button>
          </div>
          {preview.results.map((r) => (
            <div key={r.client}>
              <p>
                <strong>{r.name}</strong> <code className="muted">{r.path}</code>
              </p>
              {r.error ? <p className="bad">{r.error}</p> : <Diff text={r.diff} />}
            </div>
          ))}
          <button
            type="button"
            className="primary"
            disabled={
              action.busy !== undefined || preview.results.every((r) => r.status === "unchanged")
            }
            onClick={() =>
              void action.run("restore", async () => {
                const done = await api.restore({ backupId: preview.id });
                setPreview(undefined);
                setRestored(done.results);
                await backups.reload();
              })
            }
          >
            Restore this copy
          </button>
        </section>
      ) : null}
    </section>
  );
}

export function Clients() {
  const data = useLoad(async () => {
    const [clients, plan] = await Promise.all([api.clients(), api.sync({ dryRun: true })]);
    return { clients: clients.clients, plan: new Map(plan.results.map((r) => [r.client, r])) };
  });
  const action = useAction();
  const [done, setDone] = useState<{ title: string; results: ClientResult[] }>();
  const [stamp, setStamp] = useState(0);
  const clients = data.data?.clients ?? [];
  const outOfSync = clients.filter(
    (c) => c.enabled && data.data?.plan.get(c.id)?.status === "planned",
  );

  const sync = (ids?: string[]) =>
    action.run("sync", async () => {
      const result = await api.sync(ids ? { clients: ids } : {});
      setDone({ title: "Synced", results: result.results });
      setStamp((n) => n + 1);
      await data.reload();
    });

  const toggle = (client: ClientStatus, path?: string) =>
    action.run(`toggle:${client.id}`, async () => {
      if (client.enabled) {
        if (
          !window.confirm(
            `Stop managing ${client.name}? mcpOS takes its entries out of the config.`,
          )
        )
          return;
        const result = await api.disableClient(client.id);
        setDone({ title: `Stopped managing ${client.name}`, results: [result.result] });
      } else {
        await api.enableClient(client.id, path);
        const result = await api.sync({ clients: [client.id] });
        setDone({ title: `Now managing ${client.name}`, results: result.results });
      }
      setStamp((n) => n + 1);
      await data.reload();
    });

  return (
    <>
      <PageHead
        title="Clients"
        lede="The AI clients mcpOS writes servers into. It only ever touches entries named mcpos-<id>, backs up each file first, and checks the result after writing."
        actions={
          <>
            <button type="button" onClick={() => void data.reload()}>
              Refresh
            </button>
            <button
              type="button"
              className="primary"
              disabled={action.busy !== undefined || outOfSync.length === 0}
              onClick={() => void sync()}
            >
              {action.busy === "sync"
                ? "Syncing…"
                : outOfSync.length
                  ? `Sync ${outOfSync.length}`
                  : "All in sync"}
            </button>
          </>
        }
      />
      {data.error ? <Notice tone="error">{data.error}</Notice> : null}
      {action.error ? <Notice tone="error">{action.error}</Notice> : null}
      {done ? <SyncResults {...done} onClose={() => setDone(undefined)} /> : null}
      {data.loading && !data.data ? (
        <Loading what="clients" />
      ) : (
        <ul className="clients">
          {[...clients]
            .sort(
              (a, b) =>
                Number(b.enabled) - Number(a.enabled) || Number(b.detected) - Number(a.detected),
            )
            .map((c) => (
              <ClientRow
                key={c.id}
                client={c}
                plan={data.data?.plan.get(c.id)}
                busy={action.busy !== undefined}
                onSync={() => void sync([c.id])}
                onToggle={(path) => void toggle(c, path)}
              />
            ))}
        </ul>
      )}
      <Backups stamp={stamp} />
    </>
  );
}
