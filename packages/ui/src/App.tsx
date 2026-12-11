import { useEffect, useState } from "react";
import { hasToken, SIGNED_OUT, signInFromUrl } from "./api.ts";
import { Catalogue } from "./views/Catalogue.tsx";
import { Clients } from "./views/Clients.tsx";
import { Logs } from "./views/Logs.tsx";
import { Overview } from "./views/Overview.tsx";
import { ServerDetail } from "./views/ServerDetail.tsx";
import { Servers } from "./views/Servers.tsx";

const readRoute = () =>
  window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);

/** Hash routes, so the service only ever serves one page: #/catalogue, #/servers/github. */
function useRoute(): string[] {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const onChange = () => setRoute(readRoute());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

const NAV = [
  { path: "", label: "Overview" },
  { path: "catalogue", label: "Catalogue" },
  { path: "servers", label: "Servers" },
  { path: "clients", label: "Clients" },
  { path: "logs", label: "Logs" },
];

function Shell(props: { children: React.ReactNode; section?: string; signedIn: boolean }) {
  return (
    <div className="shell">
      <header className="masthead">
        <a className="brand" href="#/">
          <span className="wordmark">mcpOS</span>
          <span className="meta">by Patchbowl</span>
        </a>
        {props.signedIn ? (
          <nav aria-label="Sections">
            {NAV.map((item) => (
              <a
                key={item.path}
                href={`#/${item.path}`}
                aria-current={props.section === item.path ? "page" : undefined}
              >
                {item.label}
              </a>
            ))}
          </nav>
        ) : null}
      </header>
      <main className="content">{props.children}</main>
    </div>
  );
}

function SignIn(props: { error?: string | undefined }) {
  return (
    <section className="signin">
      <h1>Open mcpOS from your terminal</h1>
      {props.error ? <p className="notice notice-error">{props.error}</p> : null}
      <p>
        The web UI signs in with a one-time link, so nothing else on this computer can use it. Run
        this, and it opens the UI signed in:
      </p>
      <pre className="command">mcpos ui</pre>
      <p className="muted">
        mcpOS must be running (<code>mcpos serve</code>). The link works once, for two minutes, and
        the sign-in lasts until you close this tab.
      </p>
    </section>
  );
}

export function App() {
  const route = useRoute();
  const [auth, setAuth] = useState<"checking" | "in" | "out">("checking");
  const [signInError, setSignInError] = useState<string | undefined>();

  useEffect(() => {
    const signIn = () =>
      void signInFromUrl().then((result) => {
        if (result === "signed-in" || (result === "no-code" && hasToken())) {
          setSignInError(undefined);
          setAuth("in");
        } else {
          if (result !== "no-code") setSignInError(result);
          setAuth("out");
        }
      });
    signIn();
    // A new link from `mcpos ui` opened in a tab that is already showing mcpOS.
    const onHash = () => {
      if (window.location.hash.includes("code=")) signIn();
    };
    window.addEventListener("hashchange", onHash);
    // A 401 from any call (say, after the service restarted with a new token) signs out.
    const onSignedOut = () => setAuth("out");
    window.addEventListener(SIGNED_OUT, onSignedOut);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener(SIGNED_OUT, onSignedOut);
    };
  }, []);

  if (auth === "checking") return <Shell signedIn={false}>{null}</Shell>;
  if (auth === "out") {
    return (
      <Shell signedIn={false}>
        <SignIn error={signInError} />
      </Shell>
    );
  }

  const [section = "", id] = route;
  let view: React.ReactNode;
  if (section === "catalogue") view = <Catalogue />;
  else if (section === "servers" && id) view = <ServerDetail id={id} key={id} />;
  else if (section === "servers") view = <Servers />;
  else if (section === "clients") view = <Clients />;
  else if (section === "logs") view = <Logs server={id} />;
  else view = <Overview />;

  return (
    <Shell signedIn section={section}>
      {view}
    </Shell>
  );
}
