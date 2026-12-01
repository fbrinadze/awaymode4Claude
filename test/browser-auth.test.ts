import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Adapter } from "../plugin/server/adapters/adapter.ts";
import { BOT_SCOPES, createAuth, GRAPH_TOOLS_ID, WORKFLOW_SCOPES, type AuthConfig } from "../plugin/server/auth.ts";
import { createAway } from "../plugin/server/away.ts";
import { finishBrowser, parseRedirect, REDIRECT, startBrowser } from "../plugin/server/browser-auth.ts";
import type { Json } from "../plugin/server/mcp.ts";
import { setupTool } from "../plugin/server/setup.ts";
import { fakeNet, formOf, memoryStore } from "./fake-net.ts";

const GRAPH = "https://graph.microsoft.com/v1.0";
const cfg: AuthConfig = { authority: "tid", clientId: "app", scopes: BOT_SCOPES, botSecret: "s3cret" };
const tokens = { access_token: "at1", refresh_token: "rt1", expires_in: 3600 };
const dirOf = () => mkdtempSync(join(tmpdir(), "away-browser-"));
const back = (state: string) => `${REDIRECT}?code=CODE1&state=${state}`;

function mk(c: AuthConfig = cfg) {
  const n = fakeNet([
    ["/oauth2/v2.0/token", () => tokens],
    [`GET ${GRAPH}/me`, () => ({ id: "user-1" })],
    [`GET ${GRAPH}/users/user-1/teamwork/installedApps/inst-1/chat`, () => ({ id: "19:chat" })],
    [`GET ${GRAPH}/users/user-1/teamwork/installedApps`, () => ({ value: [{ id: "inst-1", teamsApp: { externalId: "b" } }] })],
    ["/activities", () => ({ id: "act" })],
    ["POST https://smba.trafficmanager.net/teams/v3/conversations", () => ({ id: "a:conv" })],
  ]);
  const store = memoryStore();
  return { ...n, store, auth: createAuth(c, n.net, store, () => 0) };
}

/** The setup tool on a real away server; `now` and `dir` let a second call simulate a restart. */
function setupRunner(h: ReturnType<typeof mk>, dir: string, now: number) {
  let cur: Adapter = { send: async () => {}, poll: async () => [], me: async () => "" };
  const out: Json[] = [];
  const away = createAway({
    adapter: { send: (t) => cur.send(t), poll: (s) => cur.poll(s), me: () => cur.me() },
    extraTools: (ctx) => [setupTool({ ctx, dir, net: h.net, auth: h.auth, tenantId: "t", botId: "b", current: () => cur, use: (a) => (cur = a) })],
    dir, project: "p", hours: 9, waitMinutes: 60, now: () => now, sleep: () => new Promise(() => {}),
    write: (l) => void out.push(JSON.parse(l)),
  });
  let id = 0;
  return async (args: Json) => {
    const n = ++id;
    await away.handle(JSON.stringify({ jsonrpc: "2.0", id: n, method: "tools/call", params: { name: "setup", arguments: args } }));
    const r = out.find((m) => m.id === n)!.result as { content: { text: string }[]; isError?: boolean };
    return { text: r.content[0]!.text, isError: !!r.isError };
  };
}

test("authorize URL: S256, state, exact redirect, the route's scopes, no secret", async () => {
  const { url, pending } = await startBrowser(mk().auth, 0);
  const u = new URL(url);
  expect(u.origin + u.pathname).toBe("https://login.microsoftonline.com/tid/oauth2/v2.0/authorize");
  const q = u.searchParams;
  expect(q.get("code_challenge_method")).toBe("S256");
  expect(q.get("redirect_uri")).toBe(REDIRECT);
  expect(q.get("scope")).toBe(BOT_SCOPES);
  expect(q.get("state")).toBe(pending.state);
  expect(q.get("response_type")).toBe("code");
  expect(q.get("client_id")).toBe("app");
  expect(url).not.toContain("s3cret");
  expect(url).not.toContain(pending.verifier);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.verifier));
  expect(q.get("code_challenge")).toBe(Buffer.from(digest).toString("base64url"));
  expect(Buffer.from(pending.verifier, "base64url")).toHaveLength(32);
});

test("workflow scopes are used on the workflow route", async () => {
  const auth = mk({ authority: "tid", clientId: "own-app", scopes: WORKFLOW_SCOPES }).auth;
  expect(new URL((await startBrowser(auth, 0)).url).searchParams.get("scope")).toBe(WORKFLOW_SCOPES);
});

test("the shared graph-tools app is refused with a clear message", async () => {
  const auth = mk({ authority: "organizations", clientId: GRAPH_TOOLS_ID, scopes: WORKFLOW_SCOPES }).auth;
  await expect(startBrowser(auth, 0)).rejects.toThrow("own sign-in app");
});

test("a wrong state is refused", () => {
  expect(() => parseRedirect(back("evil"), "good")).toThrow("state");
});

test("error=access_denied gives a clear message", () => {
  const url = `${REDIRECT}?error=access_denied&error_description=${encodeURIComponent("User declined")}&state=s`;
  expect(() => parseRedirect(url, "s")).toThrow("declined");
  expect(() => parseRedirect("not a url", "s")).toThrow("address");
  expect(() => parseRedirect(`${REDIRECT}?state=s`, "s")).toThrow("code");
});

test("redeem posts authorization_code with the verifier and keeps the refresh token", async () => {
  const h = mk();
  const dir = dirOf();
  const { pending } = await startBrowser(h.auth, 0);
  writeFileSync(join(dir, "browser.json"), JSON.stringify(pending));
  await finishBrowser(h.auth, dir, 0, back(pending.state));
  const f = formOf(h.calls[0]!);
  expect(f).toMatchObject({ grant_type: "authorization_code", code: "CODE1", code_verifier: pending.verifier, redirect_uri: REDIRECT, client_id: "app", scope: BOT_SCOPES });
  expect(f.client_secret).toBeUndefined();
  expect(h.store.data.get("graph-refresh-token")).toBe("rt1");
  expect(existsSync(join(dir, "browser.json"))).toBe(false);
});

test("pending state is saved by setup start, survives a restart, and expires", async () => {
  const dir = dirOf();
  const T = 1e12;
  const start = await setupRunner(mk(), dir, T)({ step: "start", method: "browser" });
  expect(start.isError).toBe(false);
  const file = join(dir, "browser.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  expect(saved.verifier).toBeTruthy();
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  const late = await setupRunner(mk(), dir, T + 11 * 60_000)({ step: "finish", redirect_url: back(saved.state) });
  expect(late.isError).toBe(true);
  expect(late.text).toContain("expired");
  expect(existsSync(file)).toBe(false);
});

test("setup finish with method browser ends paired, like device code", async () => {
  const dir = dirOf();
  const run = setupRunner(mk(), dir, 0);
  const s = await run({ step: "start", method: "browser" });
  const state = new URL(/https:\/\/\S+authorize\S+/.exec(s.text)![0]).searchParams.get("state")!;
  const f = await run({ step: "finish", redirect_url: back(state) });
  expect(f.isError).toBe(false);
  expect(f.text).toContain("Test message sent");
});

test("the installers set the nativeclient redirect on create and update", () => {
  for (const f of ["setup/create-app.ps1", "setup/create-app.sh"]) {
    const t = readFileSync(join(import.meta.dir, "..", f), "utf8");
    expect(t).toContain("--public-client-redirect-uris");
    expect(t).toContain("https://login.microsoftonline.com/common/oauth2/nativeclient");
  }
});

test("finish without redirect_url while a browser sign-in waits asks for the address and keeps it", async () => {
  const dir = dirOf();
  const run = setupRunner(mk(), dir, 0);
  const s = await run({ step: "start", method: "browser" });
  const state = new URL(/https:\/\/\S+authorize\S+/.exec(s.text)![0]).searchParams.get("state")!;
  const early = await run({ step: "finish" });
  expect(early.text).toContain("Paste the address of the page you landed on (redirect_url)");
  expect(existsSync(join(dir, "browser.json"))).toBe(true);
  expect((await run({ step: "finish", redirect_url: back(state) })).text).toContain("Test message sent");
});

test("finish with redirect_url but nothing waiting says it may already be saved", async () => {
  const r = await setupRunner(mk(), dirOf(), 0)({ step: "finish", redirect_url: back("x") });
  expect(r.isError).toBe(true);
  expect(r.text).toContain("without redirect_url");
});

test("a pasted error is capped and stripped of control characters", () => {
  const url = `${REDIRECT}?error=server_error&error_description=${encodeURIComponent("bad\u0007\u001b[31m" + "x".repeat(500))}&state=s`;
  let msg = "";
  try { parseRedirect(url, "s"); } catch (e) { msg = (e as Error).message; }
  expect(msg).toContain("server_error");
  expect(msg).not.toMatch(/[\u0000-\u001f]/);
  expect(msg.length).toBeLessThan(300);
});
