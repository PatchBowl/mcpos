import { useMemo, useState } from "react";
import { api, type CatalogEntry, type ClientResult } from "../api.ts";
import { Empty, Loading, Notice, PageHead, Pill, useAction, useLoad } from "../kit.tsx";
import { SyncResults } from "./SyncResults.tsx";

const CATEGORY_NAMES: Record<string, string> = {
  ai: "AI",
  data: "Data",
  "dev-tools": "Developer tools",
  infra: "Infrastructure",
  other: "Other",
  productivity: "Productivity",
  web: "Web",
};

function sourceText(entry: CatalogEntry): string {
  const { source } = entry;
  const name = source.package ?? source.repo ?? entry.id;
  return `${source.type} ${name}${source.version ? `@${source.version}` : ""}`;
}

export function Catalogue() {
  const catalog = useLoad(() => api.catalog());
  const action = useAction();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [results, setResults] = useState<{ title: string; results: ClientResult[] }>();

  const entries = catalog.data?.entries ?? [];
  const installed = new Set(catalog.data?.installed ?? []);
  const categories = useMemo(() => [...new Set(entries.map((e) => e.category))].sort(), [entries]);
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter((e) => {
      if (category !== "all" && e.category !== category) return false;
      const text = [e.id, e.name, e.description, ...e.tags].join(" ").toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [entries, query, category]);

  const install = (entry: CatalogEntry) =>
    action.run(`install:${entry.id}`, async () => {
      const done = await api.install([entry.id]);
      setResults({ title: `Installed ${entry.name}`, results: done.results });
      await catalog.reload();
    });

  return (
    <>
      <PageHead
        title="Catalogue"
        lede="Every server here is pinned to an exact version. Installing one writes it into each AI client mcpOS manages; its secrets stay in the mcpOS vault."
      />
      {catalog.data?.warning ? <Notice>{catalog.data.warning}</Notice> : null}
      {catalog.error ? <Notice tone="error">{catalog.error}</Notice> : null}
      {action.error ? <Notice tone="error">{action.error}</Notice> : null}
      {results ? (
        <SyncResults
          title={results.title}
          results={results.results}
          onClose={() => setResults(undefined)}
        />
      ) : null}

      <div className="filters">
        <label>
          <span>Search</span>
          <input
            type="search"
            value={query}
            placeholder="github, files, browser…"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label>
          <span>Category</span>
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="all">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_NAMES[c] ?? c}
              </option>
            ))}
          </select>
        </label>
        <span className="muted count">
          {shown.length} of {entries.length}
        </span>
      </div>

      {catalog.loading && !catalog.data ? (
        <Loading what="the catalogue" />
      ) : shown.length === 0 ? (
        <Empty>No servers match. Try fewer words, or all categories.</Empty>
      ) : (
        <ul className="cards">
          {shown.map((e) => {
            const required = e.secrets.filter((s) => s.required);
            return (
              <li key={e.id} className="card">
                <div className="card-head">
                  <h2>{e.name}</h2>
                  <span className="muted">{CATEGORY_NAMES[e.category] ?? e.category}</span>
                </div>
                <p>{e.description}</p>
                <dl className="facts">
                  <div>
                    <dt>Source</dt>
                    <dd>
                      <code>{sourceText(e)}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Licence</dt>
                    <dd>{e.license}</dd>
                  </div>
                  {required.length > 0 ? (
                    <div>
                      <dt>Needs</dt>
                      <dd>{required.map((s) => s.key).join(", ")}</dd>
                    </div>
                  ) : null}
                </dl>
                <div className="card-actions">
                  {installed.has(e.id) ? (
                    <>
                      <Pill label="installed" tone="ok" />
                      <a href={`#/servers/${encodeURIComponent(e.id)}`}>Set up</a>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="primary"
                      disabled={action.busy !== undefined}
                      onClick={() => void install(e)}
                    >
                      {action.busy === `install:${e.id}` ? "Installing…" : "Install"}
                    </button>
                  )}
                  {e.homepage ? (
                    <a href={e.homepage} target="_blank" rel="noreferrer noopener">
                      Homepage
                    </a>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
