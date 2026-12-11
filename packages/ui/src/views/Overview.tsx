import { api, type Check } from "../api.ts";
import {
  duration,
  Empty,
  Loading,
  Notice,
  PageHead,
  Pill,
  plural,
  useLoad,
  when,
} from "../kit.tsx";

function CheckRow(props: { check: Check }) {
  const { check } = props;
  return (
    <li className={`check check-${check.status}`}>
      <Pill label={check.status} />
      <div>
        <strong>{check.title}</strong>
        <p>{check.detail}</p>
        {check.fix && check.status !== "ok" ? <pre className="command">{check.fix}</pre> : null}
      </div>
    </li>
  );
}

export function Overview() {
  const health = useLoad(() => api.status());
  const doctor = useLoad(() => api.doctor());
  const servers = health.data?.servers ?? [];
  const checks = doctor.data?.checks ?? [];
  const failing = checks.filter((c) => c.status === "fail");
  const warnings = checks.filter((c) => c.status === "warn");
  const running = servers.filter((s) => s.state === "running").length;
  const crashed = servers.filter((s) => s.state === "crashed").length;

  return (
    <>
      <PageHead
        title="Overview"
        lede={
          servers.length === 0
            ? "Nothing installed yet. Pick servers from the catalogue and mcpOS writes them into your AI clients."
            : `${plural(servers.length, "server")}: ${running} running, ${crashed} crashed.`
        }
        actions={
          <button
            type="button"
            onClick={() => {
              void health.reload();
              void doctor.reload();
            }}
          >
            Refresh
          </button>
        }
      />

      <section aria-labelledby="health-title">
        <h2 id="health-title">Servers</h2>
        {health.error ? <Notice tone="error">{health.error}</Notice> : null}
        {health.loading && !health.data ? (
          <Loading what="server health" />
        ) : servers.length === 0 ? (
          <Empty>
            <a href="#/catalogue">Browse the catalogue</a> to install your first server.
          </Empty>
        ) : (
          <table>
            <thead>
              <tr>
                <th scope="col">Server</th>
                <th scope="col">State</th>
                <th scope="col">Uptime</th>
                <th scope="col">Last start</th>
                <th scope="col">Crashes (24h / all)</th>
                <th scope="col">Last error</th>
              </tr>
            </thead>
            <tbody>
              {servers.map((s) => (
                <tr key={s.serverId}>
                  <th scope="row">
                    <a href={`#/servers/${encodeURIComponent(s.serverId)}`}>{s.serverId}</a>
                  </th>
                  <td>
                    <Pill label={s.state} />
                    {s.active > 1 ? <span className="muted"> ×{s.active}</span> : null}
                  </td>
                  <td>{duration(s.uptimeMs)}</td>
                  <td>{when(s.lastStartedAt)}</td>
                  <td className={s.crashes24h > 0 ? "bad" : undefined}>
                    {s.crashes24h} / {s.crashes}
                  </td>
                  <td className="clip">
                    {s.state === "crashed"
                      ? (s.error ?? s.lastStderr ?? `exit ${s.exitCode ?? s.signal}`)
                      : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section aria-labelledby="doctor-title">
        <h2 id="doctor-title">Doctor</h2>
        {doctor.error ? <Notice tone="error">{doctor.error}</Notice> : null}
        {doctor.loading && !doctor.data ? (
          <Loading what="checks" />
        ) : (
          <>
            <p className="lede">
              {failing.length === 0 && warnings.length === 0
                ? "Everything looks right."
                : [
                    failing.length ? plural(failing.length, "problem") : "",
                    warnings.length ? plural(warnings.length, "warning") : "",
                  ]
                    .filter(Boolean)
                    .join(", ")}
            </p>
            <ul className="checks">
              {[...failing, ...warnings, ...checks.filter((c) => c.status === "ok")].map((c) => (
                <CheckRow key={c.id} check={c} />
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
}
