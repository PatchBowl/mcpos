import { VERSION } from "@mcpos/core";
import { describe, expect, it } from "vitest";
import { HELP, run } from "./main.ts";

describe("run", () => {
  it("prints help with no arguments", () => {
    expect(run([])).toEqual({ code: 0, stdout: HELP, stderr: "" });
  });

  it.each(["help", "-h", "--help"])("prints help for %s", (flag) => {
    expect(run([flag]).stdout).toBe(HELP);
  });

  it.each(["version", "-v", "--version"])("prints the version for %s", (flag) => {
    expect(run([flag])).toEqual({ code: 0, stdout: `${VERSION}\n`, stderr: "" });
  });

  it("fails with exit code 2 on an unknown command", () => {
    const result = run(["frobnicate"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('unknown command "frobnicate"');
  });
});
