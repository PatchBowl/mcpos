import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Diff, duration, Pill, plural } from "./kit.tsx";

describe("Diff", () => {
  it("marks added, removed and context lines", () => {
    const html = renderToStaticMarkup(
      <Diff text={"--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same"} />,
    );
    expect(html).toContain('<span class="diff-del">-old');
    expect(html).toContain('<span class="diff-add">+new');
    expect(html).toContain('<span class="diff-file">--- a');
    expect(html).toContain('<span class="diff-hunk">@@');
    expect(html).toContain('<span class="diff-ctx"> same');
  });

  it("says when nothing changes", () => {
    expect(renderToStaticMarkup(<Diff text="" />)).toContain("No changes.");
  });
});

describe("helpers", () => {
  it("colour states by meaning", () => {
    expect(renderToStaticMarkup(<Pill label="crashed" />)).toContain("pill-bad");
    expect(renderToStaticMarkup(<Pill label="running" />)).toContain("pill-ok");
    expect(renderToStaticMarkup(<Pill label="out of sync" />)).toContain("pill-warn");
  });

  it("format durations and counts", () => {
    expect(duration(null)).toBe("-");
    expect(duration(3_400)).toBe("3s");
    expect(duration(250_000)).toBe("4m 10s");
    expect(duration(76 * 3600_000)).toBe("3d 4h");
    expect(plural(1, "crash")).toBe("1 crash");
    expect(plural(2, "tool")).toBe("2 tools");
  });
});
