import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "catalog-schema",
    include: ["src/**/*.test.ts"],
  },
});
