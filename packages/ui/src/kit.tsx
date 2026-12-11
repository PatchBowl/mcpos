import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api.ts";

/**
 * Loads data on mount, again whenever `deps` change, and on demand; keeps the
 * last good value while reloading.
 */
export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[] = []) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const latest = useRef(load);
  latest.current = load;
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await latest.current());
      setError(undefined);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  const key = JSON.stringify(deps);
  useEffect(() => {
    void key;
    void reload();
  }, [reload, key]);
  return { data, error, loading, reload };
}

/** Runs one action at a time and remembers its error. */
export function useAction() {
  const [busy, setBusy] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const run = useCallback(async (label: string, work: () => Promise<unknown>) => {
    setBusy(label);
    setError(undefined);
    try {
      await work();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      return false;
    } finally {
      setBusy(undefined);
    }
  }, []);
  return { busy, error, run, clearError: () => setError(undefined) };
}

export function PageHead(props: { title: string; lede?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-title">
        <h1>{props.title}</h1>
        {props.lede ? <p className="lede">{props.lede}</p> : null}
      </div>
      {props.actions ? <div className="page-actions">{props.actions}</div> : null}
    </header>
  );
}

export function Notice(props: { tone?: "error" | "warn" | "ok"; children: ReactNode }) {
  return (
    <div
      className={`notice notice-${props.tone ?? "warn"}`}
      role={props.tone === "error" ? "alert" : "status"}
    >
      {props.children}
    </div>
  );
}

export function Loading(props: { what: string }) {
  return <p className="muted">Loading {props.what}…</p>;
}

export function Empty(props: { children: ReactNode }) {
  return <div className="empty">{props.children}</div>;
}

const TONES: Record<string, string> = {
  running: "ok",
  ok: "ok",
  "in sync": "ok",
  written: "ok",
  restored: "ok",
  stopped: "neutral",
  never: "neutral",
  unchanged: "neutral",
  off: "neutral",
  warn: "warn",
  planned: "warn",
  "out of sync": "warn",
  crashed: "bad",
  fail: "bad",
  error: "bad",
};

export function Pill(props: { label: string; tone?: string }) {
  const tone = props.tone ?? TONES[props.label] ?? "neutral";
  return <span className={`pill pill-${tone}`}>{props.label}</span>;
}

/** A unified diff with added and removed lines marked. */
export function Diff(props: { text: string }) {
  if (!props.text.trim()) return <p className="muted">No changes.</p>;
  return (
    <pre className="diff">
      {props.text.split("\n").map((line, i) => {
        const kind =
          line.startsWith("+++") || line.startsWith("---")
            ? "file"
            : line.startsWith("@@")
              ? "hunk"
              : line.startsWith("+")
                ? "add"
                : line.startsWith("-")
                  ? "del"
                  : "ctx";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: diff lines have no identity of their own
          <span key={i} className={`diff-${kind}`}>
            {line}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

export function when(iso: string | null | undefined): string {
  if (!iso) return "-";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "-";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
