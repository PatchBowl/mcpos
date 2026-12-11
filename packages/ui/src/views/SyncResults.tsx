import type { ClientResult } from "../api.ts";
import { Diff, Empty, Pill } from "../kit.tsx";

const STATUS: Record<ClientResult["status"], string> = {
  written: "written",
  planned: "planned",
  unchanged: "unchanged",
  error: "error",
};

/** What a sync, install or uninstall did (or would do) to each client's config. */
export function SyncResults(props: {
  title: string;
  results: ClientResult[];
  onClose?: () => void;
}) {
  const { results } = props;
  return (
    <section className="panel" aria-label={props.title}>
      <div className="panel-head">
        <h2>{props.title}</h2>
        {props.onClose ? (
          <button type="button" className="quiet" onClick={props.onClose}>
            Close
          </button>
        ) : null}
      </div>
      {results.length === 0 ? (
        <Empty>
          No AI clients to write to. mcpOS looks for Claude Desktop, Claude Code, Cursor, Cline,
          Windsurf, Zed and VS Code; <a href="#/clients">add one by its config file</a>.
        </Empty>
      ) : (
        <>
          {results.some((r) => r.status === "written") ? (
            <p className="muted">
              Restart the changed clients (or reload their MCP servers) to pick this up.
            </p>
          ) : null}
          {results.map((r) => (
            <details key={r.client} open={r.status === "error" || r.status === "planned"}>
              <summary>
                <Pill label={STATUS[r.status]} /> <strong>{r.name}</strong>{" "}
                <code className="muted">{r.path}</code>
              </summary>
              {r.error ? <p className="bad">{r.error}</p> : <Diff text={r.diff} />}
            </details>
          ))}
        </>
      )}
    </section>
  );
}
