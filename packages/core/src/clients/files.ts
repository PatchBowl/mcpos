import { randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const errorCode = (error: unknown) => (error as { code?: string }).code;

/** The file's text, or null when it does not exist. */
export function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

export function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The file a write should go to. A config kept in a dotfiles repo and linked
 * into place stays a link: mcpOS writes through to the file it points at.
 */
export function writeTarget(path: string): string {
  try {
    if (lstatSync(path).isSymbolicLink()) return realpathSync(path);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  return path;
}

const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Writes a whole file or nothing: the text goes to a temporary file beside it,
 * which then replaces the original in one rename. A client reading at the same
 * moment sees the old file or the new one, never half of either. The original's
 * permissions are kept; a new file is readable by its owner only.
 */
export async function writeAtomic(path: string, text: string): Promise<void> {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  let mode = 0o600;
  try {
    mode = statSync(path).mode & 0o777;
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  const temp = join(dir, `.${basename(path)}.mcpos-${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(temp, text, { mode });
  try {
    if (process.platform !== "win32") chmodSync(temp, mode);
    // Windows refuses the rename while another process has the file open; that
    // passes quickly, so try again for a moment before giving up.
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(temp, path);
        return;
      } catch (error) {
        if (attempt >= 20 || !RETRYABLE.has(errorCode(error) ?? "")) throw error;
        await new Promise((done) => setTimeout(done, 50));
      }
    }
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export function removeFile(path: string): void {
  rmSync(path, { force: true });
}
