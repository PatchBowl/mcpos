import { api } from "../api.ts";
import { duration, Empty, Loading, Notice, PageHead, Pill, useLoad, when } from "../kit.tsx";

export function Servers() {
  const data = useLoad(async () => {
    const [catalog, status] = await Promise.all([api.catalog(), api.status()]);
    return { catalog, status };
  });
  const entries = new Map((data.data?.catalog.entries ?? []).map((e) => [e.id, e]));
  const health = new Map((data.data?.status.servers ?? []).map((h) => [h.serverId, h]));
  const installed = data.data?.catalog.installed ?? [];

  return (
    <>
      <PageHead
        title="Servers"
        lede="The servers mcpOS writes into your AI clients. Open one to set its secrets and settings, test it, or read its logs."
        actions={
          <button type="button" onClick={() => void data.reload()}>
            Refresh
          </button>
        }
      />
      {data.error ? <Notice tone="error">{data.error}</Notice> : null}
      {data.loading && !data.data ? (
        <Loading what="servers" />
      ) : installed.length === 0 ? (
        <Empty>
          Nothing installed yet. <a href="#/catalogue">Browse the catalogue</a>.
        </Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Server</th>
              <th scope="col">State</th>
              <th scope="col">Uptime</th>
              <th scope="col">Last start</th>
              <th scope="col">Crashes (24h)</th>
              <th scope="col">Runs with</th>
            </tr>
          </thead>
          <tbody>
            {installed.map((id) => {
              const entry = entries.get(id);
              const h = health.get(id);
              return (
                <tr key={id}>
                  <th scope="row">
                    <a href={`#/servers/${encodeURIComponent(id)}`}>{entry?.name ?? id}</a>
                    {entry ? null : <span className="bad"> (no longer in the catalogue)</span>}
                  </th>
                  <td>{h ? <Pill label={h.state} /> : "-"}</td>
                  <td>{duration(h?.uptimeMs)}</td>
                  <td>{when(h?.lastStartedAt)}</td>
                  <td className={h && h.crashes24h > 0 ? "bad" : undefined}>
                    {h?.crashes24h ?? 0}
                  </td>
                  <td>
                    <code>{entry?.runtime.command ?? "-"}</code>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}
