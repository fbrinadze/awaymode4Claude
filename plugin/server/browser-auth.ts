import { GRAPH_TOOLS_ID, type Auth } from "./auth.ts";
import { HttpError } from "./http.ts";
import { savePending, takePending } from "./pending.ts";
import { consentHelp } from "./setup-workflow.ts";

/** Microsoft's own blank page: no listener on this computer, the user pastes the address back. */
export const REDIRECT = "https://login.microsoftonline.com/common/oauth2/nativeclient";
export const BROWSER_FILE = "browser.json";
const LIFETIME_MS = 10 * 60_000;

export interface BrowserPending {
  verifier: string;
  state: string;
  expiresAt: number;
}

const rand = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

/** A PKCE (S256) authorize URL and the secrets that must stay on this computer. */
export async function startBrowser(auth: Auth, now: number): Promise<{ url: string; pending: BrowserPending }> {
  const { clientId, scopes } = auth.cfg;
  if (clientId === GRAPH_TOOLS_ID) {
    throw new Error("Browser sign-in needs your own sign-in app; Microsoft's shared Graph tools app may not accept it. Rerun the installer with the workflow route's own app (not -SignInApp graph-tools), or use the sign-in code.");
  }
  const verifier = rand();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const pending = { verifier, state: rand(), expiresAt: now + LIFETIME_MS };
  const q = new URLSearchParams({
    client_id: clientId, response_type: "code", redirect_uri: REDIRECT, scope: scopes,
    code_challenge: Buffer.from(digest).toString("base64url"), code_challenge_method: "S256",
    state: pending.state, prompt: "select_account",
  });
  return { url: `${auth.authorizeBase}?${q}`, pending };
}

/** The authorization code from the pasted address. Errors never repeat the address. */
export function parseRedirect(raw: string, state: string): string {
  let q: URLSearchParams;
  try {
    q = new URL(raw.trim()).searchParams;
  } catch {
    throw new Error("That doesn't look like the address Microsoft sent the browser to. Paste the whole address from the blank page.");
  }
  const error = q.get("error");
  if (error) {
    const body = { error, error_description: q.get("error_description") ?? "" };
    const tidy = (v: string) => v.split("\n")[0]!.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200); // the address is pasted text: never echo it whole
    throw consentHelp(new HttpError(400, body, error)) ?? new Error(`Microsoft refused the sign-in (${tidy(error)}): ${tidy(body.error_description)}`);
  }
  if (q.get("state") !== state) throw new Error("The sign-in's state doesn't match this setup. Start browser sign-in again and use the new link.");
  const code = q.get("code");
  if (!code) throw new Error("The address has no code. Paste the whole address from the blank page after signing in.");
  return code;
}

export async function startBrowserSignIn(auth: Auth, dir: string, now: number): Promise<string> {
  const { url, pending } = await startBrowser(auth, now);
  savePending(dir, BROWSER_FILE, pending);
  return `Show the user this link to open and sign in: ${url}\nAfterwards the browser shows a blank page; ask them to paste that page's whole address into the chat, then call setup with step "finish" and redirect_url set to it. Never ask for a password.`;
}

/** Redeems a pasted address once. The pending file is deleted on read, valid or not. */
export async function finishBrowser(auth: Auth, dir: string, now: number, redirectUrl: string): Promise<void> {
  const p = takePending<BrowserPending>(dir, BROWSER_FILE, now);
  if (!p) throw new Error('The browser sign-in expired or was never started. If the user already signed in it may be saved: call setup with step "finish" without redirect_url to check. Otherwise call setup with step "start" and method "browser" again.');
  const code = parseRedirect(redirectUrl, p.state);
  await auth.redeemCode(code, p.verifier, REDIRECT).catch((e) => { throw consentHelp(e) ?? e; });
}
