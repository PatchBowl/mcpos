import { describe, expect, it } from "vitest";
import { dataDir } from "./paths.ts";

describe("dataDir", () => {
  it("uses Application Support on macOS", () => {
    expect(dataDir({ platform: "darwin", home: "/Users/ada", env: {} })).toBe(
      "/Users/ada/Library/Application Support/mcpOS",
    );
  });

  it("uses APPDATA on Windows", () => {
    expect(
      dataDir({
        platform: "win32",
        home: "C:\\Users\\ada",
        env: { APPDATA: "C:\\Users\\ada\\AppData\\Roaming" },
      }),
    ).toBe("C:\\Users\\ada\\AppData\\Roaming\\mcpOS");
  });

  it("falls back to the roaming folder when APPDATA is missing on Windows", () => {
    expect(dataDir({ platform: "win32", home: "C:\\Users\\ada", env: {} })).toBe(
      "C:\\Users\\ada\\AppData\\Roaming\\mcpOS",
    );
  });

  it("follows XDG_DATA_HOME on Linux", () => {
    expect(
      dataDir({ platform: "linux", home: "/home/ada", env: { XDG_DATA_HOME: "/data/ada" } }),
    ).toBe("/data/ada/mcpos");
  });

  it("defaults to ~/.local/share on Linux", () => {
    expect(dataDir({ platform: "linux", home: "/home/ada", env: {} })).toBe(
      "/home/ada/.local/share/mcpos",
    );
  });

  it("lets MCPOS_DATA_DIR override every platform", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      expect(dataDir({ platform, home: "/h", env: { MCPOS_DATA_DIR: "/srv/mcpos" } })).toBe(
        "/srv/mcpos",
      );
    }
  });

  it("ignores a blank MCPOS_DATA_DIR", () => {
    expect(dataDir({ platform: "linux", home: "/home/ada", env: { MCPOS_DATA_DIR: "  " } })).toBe(
      "/home/ada/.local/share/mcpos",
    );
  });
});
