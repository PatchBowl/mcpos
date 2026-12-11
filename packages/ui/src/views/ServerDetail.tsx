import { type FormEvent, useState } from "react";
import {
  api,
  type ClientResult,
  type ProbeResult,
  type SecretState,
  type SettingState,
} from "../api.ts";
import {
  duration,
  Loading,
  Notice,
  PageHead,
  Pill,
  plural,
  useAction,
  useLoad,
  when,
} from "../kit.tsx";
import { LogLines } from "./Logs.tsx";
import { SyncResults } from "./SyncResults.tsx";

function SecretRow(props: { serverId: string; secret: SecretState; onChange: () => void }) {
  const { serverId, secret } = props;
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(false);
  const action = useAction();

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!value) return;
    const ok = await action.run("save", () => api.setSecret(serverId, secret.key, value));
    if (ok) {
      setValue("");
      setEditing(false);
      props.onChange();
    }
  };

  return (
    <li className="field">
      <div className="field-head">
        <code>{secret.key}</code>
        {secret.set ? (
          <Pill label="set" tone="ok" />
        ) : (
          <Pill
            label={secret.required ? "missing" : "not set"}
            tone={secret.required ? "bad" : "neutral"}
          />
        )}
        {secret.required ? null : <span className="muted">optional</span>}
      </div>
      <p className="muted">
        {secret.description}
        {secret.docs ? (
          <>
            {" "}
            <a href={secret.docs} target="_blank" rel="noreferrer noopener">
              How to get one
            </a>
          </>
        ) : null}
      </p>
      {secret.set && !editing ? (
        <div className="field-actions">
          <span className="muted">
            Saved {when(secret.rotatedAt ?? secret.updatedAt)}. The value is never shown.
          </span>
          <button type="button" onClick={() => setEditing(true)}>
            Replace
          </button>
          <button
            type="button"
            className="danger"
            disabled={action.busy !== undefined}
            onClick={() =>
              void action.run("delete", async () => {
                await api.deleteSecret(serverId, secret.key);
                props.onChange();
              })
            }
          >
            Delete
          </button>
        </div>
      ) : (
        <form className="field-actions" onSubmit={(e) => void save(e)}>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label={`Value for ${secret.key}`}
            placeholder="Paste the value"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <button type="submit" className="primary" disabled={!value || action.busy !== undefined}>
            {action.busy === "save" ? "Saving…" : "Save"}
          </button>
          {editing ? (
            <button type="button" className="quiet" onClick={() => setEditing(false)}>
              Cancel
            </button>
          ) : null}
        </form>
      )}
      {action.error ? <p className="bad">{action.error}</p> : null}
    </li>
  );
}

function SettingRow(props: { serverId: string; setting: SettingState; onChange: () => void }) {
  const { serverId, setting } = props;
  const list = setting.type === "path-list";
  const shown = setting.value
    ? list
      ? (JSON.parse(setting.value) as string[]).join("\n")
      : setting.value
    : "";
  const [value, setValue] = useState(shown);
  const action = useAction();

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const next = list
      ? value
          .split("\n")
          .map((v) => v.trim())
          .filter(Boolean)
      : value.trim();
    const ok = await action.run("save", () =>
      next.length === 0
        ? api.unsetSetting(serverId, setting.key)
        : api.setSetting(serverId, setting.key, next),
    );
    if (ok) props.onChange();
  };

  return (
    <li className="field">
      <div className="field-head">
        <code>{setting.key}</code>
        {setting.value ? (
          <Pill label="set" tone="ok" />
        ) : setting.default ? (
          <Pill label="default" tone="neutral" />
        ) : (
          <Pill
            label={setting.required ? "missing" : "not set"}
            tone={setting.required ? "bad" : "neutral"}
          />
        )}
      </div>
      <p className="muted">
        {setting.description}
        {setting.default ? ` Default: ${setting.default}.` : ""}
      </p>
      <form className="field-actions" onSubmit={(e) => void save(e)}>
        {list ? (
          <textarea
            rows={3}
            aria-label={`${setting.key}, one path per line`}
            placeholder="One path per line"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        ) : (
          <input
            type="text"
            aria-label={setting.key}
            placeholder={setting.default ?? ""}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
        <button type="submit" disabled={value === shown || action.busy !== undefined}>
          {action.busy ? "Saving…" : value.trim() ? "Save" : "Clear"}
        </button>
      </form>
      {action.error ? <p className="bad">{action.error}</p> : null}
    </li>
  );
}

function TestResult(props: { result: ProbeResult }) {
  const { result } = props;
  if (!result.ok) {
    return (
      <Notice tone="error">
        <p>
          <strong>Test failed:</strong> {result.error}
        </p>
        {result.stderr.length > 0 ? (
          <>
            <p>Last lines it wrote to stderr:</p>
            <pre className="log">{result.stderr.join("\n")}</pre>
          </>
        ) : null}
      </Notice>
    );
  }
  return (
    <Notice tone="ok">
      <p>
        <strong>Passed:</strong> {result.server?.name} {result.server?.version}
        {result.protocolVersion ? `, MCP ${result.protocolVersion}` : ""}. Answered in{" "}
        {result.timings.initializeMs}ms, {plural(result.tools.length, "tool")} listed.
      </p>
      {result.tools.length > 0 ? (
        <ul className="tools">
          {result.tools.map((t) => (
            <li key={t.name}>
              <code>{t.name}</code>{" "}
              <span className="muted">{(t.description ?? "").split("\n")[0]}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Notice>
  );
}

export function ServerDetail(props: { id: string }) {
  const { id } = props;
  const data = useLoad(async () => {
    const [catalog, status, secrets, settings, logs] = await Promise.all([
      api.catalog(),
      api.serverStatus(id),
      api.secrets(id),
      api.settings(id),
      api.logs({ server: id, limit: 50 }),
    ]);
    return { catalog, health: status.servers[0], secrets, settings, logs };
  }, [id]);
  const action = useAction();
  const [test, setTest] = useState<ProbeResult>();
  const [changed, setChanged] = useState<{ title: string; results: ClientResult[] }>();

  if (data.error && !data.data) return <Notice tone="error">{data.error}</Notice>;
  if (!data.data) return <Loading what={id} />;

  const entry = data.data.catalog.entries.find((e) => e.id === id);
  const installed = data.data.catalog.installed.includes(id);
  const h = data.data.health;
  const missing =
    data.data.secrets.secrets.filter((s) => s.required && !s.set).length +
    data.data.settings.settings.filter((s) => s.required && !s.value && !s.default).length;

  return (
    <>
      <p className="crumbs">
        <a href="#/servers">Servers</a> /
      </p>
      <PageHead
        title={entry?.name ?? id}
        lede={entry?.description}
        actions={
          <>
            <button
              type="button"
              className="primary"
              disabled={action.busy !== undefined || missing > 0}
              title={missing > 0 ? "Set the missing values first" : undefined}
              onClick={() =>
                void action.run("test", async () => {
                  setTest(undefined);
                  setTest(await api.test(id));
                  await data.reload();
                })
              }
            >
              {action.busy === "test" ? "Testing…" : "Test"}
            </button>
            {installed ? (
              <button
                type="button"
                className="danger"
                disabled={action.busy !== undefined}
                onClick={() => {
                  if (
                    !window.confirm(
                      `Remove ${entry?.name ?? id} from every AI client? Its secrets stay in the vault.`,
                    )
                  )
                    return;
                  void action.run("uninstall", async () => {
                    const done = await api.uninstall(id);
                    setChanged({
                      title: `Uninstalled ${entry?.name ?? id}`,
                      results: done.results,
                    });
                    await data.reload();
                  });
                }}
              >
                {action.busy === "uninstall" ? "Removing…" : "Uninstall"}
              </button>
            ) : (
              <button
                type="button"
                disabled={action.busy !== undefined}
                onClick={() =>
                  void action.run("install", async () => {
                    const done = await api.install([id]);
                    setChanged({ title: `Installed ${entry?.name ?? id}`, results: done.results });
                    await data.reload();
                  })
                }
              >
                Install
              </button>
            )}
          </>
        }
      />
      {action.busy === "test" ? (
        <p className="muted">
          Starting {id} and running the MCP handshake. A first start may download it.
        </p>
      ) : null}
      {action.error ? <Notice tone="error">{action.error}</Notice> : null}
      {test ? <TestResult result={test} /> : null}
      {changed ? <SyncResults {...changed} onClose={() => setChanged(undefined)} /> : null}
      {missing > 0 ? (
        <Notice>
          {plural(missing, "required value")} not set yet, so this server will not start. Set them
          below.
        </Notice>
      ) : null}

      <div className="split">
        <section aria-labelledby="health-title">
          <h2 id="health-title">Health</h2>
          {h ? (
            <dl className="facts">
              <div>
                <dt>State</dt>
                <dd>
                  <Pill label={h.state} />
                  {h.active > 1 ? ` (${h.active} running)` : ""}
                </dd>
              </div>
              <div>
                <dt>Last start</dt>
                <dd>
                  {when(h.lastStartedAt)}
                  {h.uptimeMs !== null
                    ? `, up ${duration(h.uptimeMs)}`
                    : h.lastRunMs !== null
                      ? `, lasted ${duration(h.lastRunMs)}`
                      : ""}
                </dd>
              </div>
              {h.state === "crashed" || h.state === "stopped" ? (
                <div>
                  <dt>Exit</dt>
                  <dd>
                    {h.signal
                      ? `signal ${h.signal}`
                      : h.exitCode !== null
                        ? `code ${h.exitCode}`
                        : "-"}
                  </dd>
                </div>
              ) : null}
              {h.error ? (
                <div>
                  <dt>Error</dt>
                  <dd className="bad">{h.error}</dd>
                </div>
              ) : null}
              <div>
                <dt>Crashes</dt>
                <dd>
                  {h.crashes24h} in the last 24 hours, {h.crashes} in all ({plural(h.runs, "run")})
                </dd>
              </div>
              {h.lastStderr ? (
                <div>
                  <dt>Last stderr</dt>
                  <dd>
                    <code>{h.lastStderr}</code>
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : null}
          {entry ? (
            <dl className="facts">
              <div>
                <dt>Runs</dt>
                <dd>
                  <code>{[entry.runtime.command, ...entry.runtime.args].join(" ")}</code>
                </dd>
              </div>
              <div>
                <dt>Licence</dt>
                <dd>{entry.license}</dd>
              </div>
            </dl>
          ) : null}
        </section>

        <section aria-labelledby="secrets-title">
          <h2 id="secrets-title">Secrets</h2>
          {data.data.secrets.secrets.length === 0 ? (
            <p className="muted">This server needs no secrets.</p>
          ) : (
            <ul className="fields">
              {data.data.secrets.secrets.map((s) => (
                <SecretRow
                  key={s.key}
                  serverId={id}
                  secret={s}
                  onChange={() => void data.reload()}
                />
              ))}
            </ul>
          )}
          {data.data.settings.settings.length > 0 ? (
            <>
              <h2>Settings</h2>
              <ul className="fields">
                {data.data.settings.settings.map((s) => (
                  <SettingRow
                    key={`${s.key}:${s.value ?? ""}`}
                    serverId={id}
                    setting={s}
                    onChange={() => void data.reload()}
                  />
                ))}
              </ul>
            </>
          ) : null}
        </section>
      </div>

      <section aria-labelledby="logs-title">
        <div className="panel-head">
          <h2 id="logs-title">Recent logs</h2>
          <a href={`#/logs/${encodeURIComponent(id)}`}>All logs</a>
        </div>
        <LogLines logs={data.data.logs.logs} />
      </section>
    </>
  );
}
