import { useState } from "react";
import { api, type LogEntry } from "../api.ts";
import { Empty, Loading, Notice, PageHead, useLoad } from "../kit.tsx";

/** Local date and 24-hour time with seconds, matching the rest of the UI's local times. */
function time(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${day} ${d.toLocaleTimeString(undefined, { hour12: false })}`;
}

/** Log lines oldest first, with mcpOS's own lines marked apart from the server's stderr. */
export function LogLines(props: { logs: LogEntry[]; showServer?: boolean }) {
  if (props.logs.length === 0)
    return <Empty>No log lines yet. They appear once a client starts the server.</Empty>;
  const ordered = [...props.logs].sort((a, b) => a.id - b.id);
  return (
    <pre className="log">
      {ordered.map((l) => (
        <span key={l.id} className={`log-${l.stream}`}>
          <span className="log-time">{time(l.at)}</span>{" "}
          {props.showServer ? <span className="log-server">{l.serverId} </span> : null}
          <span className="log-tag">{l.stream === "event" ? "[mcpos]" : "[stderr]"}</span> {l.line}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

export function Logs(props: { server?: string | undefined }) {
  const [limit, setLimit] = useState(200);
  const catalog = useLoad(() => api.catalog());
  const logs = useLoad(
    () => api.logs({ ...(props.server ? { server: props.server } : {}), limit }),
    [props.server, limit],
  );
  const installed = catalog.data?.installed ?? [];

  return (
    <>
      <PageHead
        title={props.server ? `Logs: ${props.server}` : "Logs"}
        lede="What servers wrote to stderr, and when mcpOS started and stopped them. Secret values are replaced with [redacted] before they are stored. mcpOS keeps the newest 1,000 lines per server."
        actions={
          <button type="button" onClick={() => void logs.reload()}>
            Refresh
          </button>
        }
      />
      <div className="filters">
        <label>
          <span>Server</span>
          <select
            value={props.server ?? ""}
            onChange={(e) => {
              window.location.hash = e.target.value
                ? `#/logs/${encodeURIComponent(e.target.value)}`
                : "#/logs";
            }}
          >
            <option value="">All servers</option>
            {[...new Set([...installed, ...(props.server ? [props.server] : [])])].map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Lines</span>
          <select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
            {[100, 200, 500, 1000].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      {logs.error ? <Notice tone="error">{logs.error}</Notice> : null}
      {logs.loading && !logs.data ? (
        <Loading what="logs" />
      ) : (
        <LogLines logs={logs.data?.logs ?? []} showServer={!props.server} />
      )}
    </>
  );
}
