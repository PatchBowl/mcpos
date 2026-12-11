import { describe, expect, it } from "vitest";
import { isWildcardHost, serviceHost } from "./server.ts";

describe("serviceHost", () => {
  it("listens on loopback unless MCPOS_HOST says otherwise", () => {
    expect(serviceHost({})).toBe("127.0.0.1");
    expect(serviceHost({ MCPOS_HOST: "  " })).toBe("127.0.0.1");
    expect(serviceHost({ MCPOS_HOST: "::1" })).toBe("::1");
  });

  it("accepts the wildcard addresses for containers", () => {
    expect(serviceHost({ MCPOS_HOST: "0.0.0.0" })).toBe("0.0.0.0");
    expect(isWildcardHost("0.0.0.0")).toBe(true);
    expect(isWildcardHost("::")).toBe(true);
    expect(isWildcardHost("127.0.0.1")).toBe(false);
  });

  it("refuses any other address", () => {
    expect(() => serviceHost({ MCPOS_HOST: "192.168.1.10" })).toThrow(/MCPOS_HOST must be/);
    expect(() => serviceHost({ MCPOS_HOST: "example.com" })).toThrow(/MCPOS_HOST must be/);
  });
});
