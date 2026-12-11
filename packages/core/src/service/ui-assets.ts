// The web UI files embedded in the compiled binary, by URL path. Running from
// source this stays null and the service reads packages/ui/dist instead;
// scripts/build.ts replaces this module while compiling.
export const EMBEDDED_UI: Readonly<Record<string, string>> | null = null;
