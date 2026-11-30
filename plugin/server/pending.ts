import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ponytail: a pending sign-in (device code, or PKCE verifier + state) is short-lived. It's kept 0600
// in plugin data only so a closed terminal doesn't lose pairing, and it's deleted the moment it's read.
export function savePending(dir: string, file: string, v: { expiresAt: number }): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), JSON.stringify(v), { mode: 0o600 });
}

/** The saved value, if still valid. Always removes the file: a pending sign-in is only ever used once. */
export function takePending<T extends { expiresAt: number }>(dir: string, file: string, now: number): T | null {
  try {
    const v = JSON.parse(readFileSync(join(dir, file), "utf8")) as T;
    return v.expiresAt > now ? v : null;
  } catch {
    return null;
  } finally {
    rmSync(join(dir, file), { force: true });
  }
}
