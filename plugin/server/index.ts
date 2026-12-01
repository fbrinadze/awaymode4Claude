import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import type { Adapter } from "./adapters/adapter.ts";
import { loadTeams, teamsAdapter, type TeamsConfig } from "./adapters/teams.ts";
import { installRef, workflowAdapter, type WorkflowConfig } from "./adapters/workflow.ts";
import { type AuthConfig, BOT_SCOPES, createAuth } from "./auth.ts";
import { createAway } from "./away.ts";
import { doctorTool } from "./doctor.ts";
import { keepAwake } from "./keepawake.ts";
import type { Net } from "./http.ts";
import { baseTag, projectKey } from "./project.ts";
import { routeConfig } from "./route-config.ts";
import { setProject } from "./state.ts";
import { secretStore } from "./secrets.ts";
import { setupTool } from "./setup.ts";

const version = (JSON.parse(readFileSync(new URL("../.claude-plugin/plugin.json", import.meta.url), "utf8")) as { version: string }).version;

const fail = async (): Promise<never> => {
  throw new Error("Away Mode isn't connected to Teams yet. Run /away-mode:setup.");
};
const notSetUp: Adapter = { send: fail, poll: fail, me: fail };

/** userConfig arrives as strings; anything unusable falls back to the default. */
const num = (v: string | undefined, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
/** 0 is valid here (auto-away off); anything unusable is off too. */
const minutesSetting = (v: string | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 240) : 0;
};
/** Comma-separated setting; unset falls back to the defaults, an explicit empty list means none. */
const list = (v: string | undefined, fallback: string[]): string[] => {
  if (v === undefined || v.includes("${")) return fallback;
  return v.split(",").map((s) => s.trim()).filter(Boolean);
};
/** An unset userConfig value may arrive empty or as the literal ${user_config.…} placeholder. */
const setting = (v: string | undefined): string => (v && !v.includes("${") ? v.trim() : "");

const dir = process.env.CLAUDE_PLUGIN_DATA;
if (!dir) {
  console.error("away-mode: CLAUDE_PLUGIN_DATA is not set");
  process.exit(1);
}
const projectDir = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const tag = baseTag(projectDir, homedir());
setProject(projectKey(projectDir), tag);

const tenantId = setting(process.env.AWAY_TENANT_ID);
const botId = setting(process.env.AWAY_BOT_ID);
const botSecret = setting(process.env.AWAY_BOT_SECRET);
const net: Net = { fetch: (url, init) => fetch(url, init), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
const routeCfg = routeConfig(process.env);
const authCfg: AuthConfig | null =
  routeCfg.route === "workflow"
    ? routeCfg.auth
    : tenantId && botId && botSecret
      ? { authority: tenantId, clientId: botId, scopes: BOT_SCOPES, botSecret }
      : null;
const auth = authCfg ? createAuth(authCfg, net, secretStore(dir), Date.now) : null;

// Swappable so a successful setup switches to Teams without a restart.
const saved = loadTeams(dir) as TeamsConfig | WorkflowConfig | null;
const wf = routeCfg.route === "workflow" && routeCfg.workflowUrl ? { url: routeCfg.workflowUrl, ref: installRef(dir) } : undefined;
function adapterFor(cfg: TeamsConfig | WorkflowConfig | null): Adapter {
  if (!auth || !cfg) return notSetUp;
  if ("route" in cfg) return wf ? workflowAdapter(cfg, wf.url, wf.ref, () => auth.graphToken(), net) : notSetUp;
  return routeCfg.route === "bot" ? teamsAdapter(dir!, cfg, auth, net) : notSetUp;
}
let current: Adapter = adapterFor(saved);
const adapter: Adapter = {
  send: (text, meta) => current.send(text, meta),
  poll: (since) => current.poll(since),
  me: () => current.me(),
};

const ka = keepAwake(); // one instance, so the doctor reports what the inbox timer holds
const instance = crypto.randomUUID(); // shared with the doctor, which only reports vacations this server owns
const autoAwayMinutes = minutesSetting(process.env.AWAY_AUTO_AWAY_MINUTES);
const away = createAway({
  adapter,
  instance,
  extraTools: (ctx) => [
    setupTool({ ctx, dir, net, auth, tenantId, botId, current: () => current, use: (a) => (current = a), workflow: wf, route: routeCfg.route }),
    doctorTool({ dir, net, auth, tenantId, botId, hasSecret: !!botSecret, now: Date.now, version, bunVersion: Bun.version, current: () => current, route: routeCfg.route, workflowUrlSet: !!routeCfg.workflowUrl, keepAwake: ka, instance, autoAwayMinutes }),
  ],
  dir,
  key: projectKey(projectDir),
  project: tag,
  hours: num(process.env.AWAY_HOURS, 9),
  waitMinutes: num(process.env.AWAY_WAIT_MINUTES, 60),
  neverRelay: list(process.env.AWAY_NEVER_RELAY, ["rm -rf", "git push --force", "deploy"]),
  endOfDay: setting(process.env.AWAY_END_OF_DAY_ACTION).toLowerCase() === "safest" ? "safest" : "park",
  sessions: setting(process.env.AWAY_SESSIONS).toLowerCase() === "one" ? "one" : "several",
  replyRouting: setting(process.env.AWAY_REPLY_ROUTING).toLowerCase() === "on",
  checkins: setting(process.env.AWAY_VACATION_CHECKINS) || undefined,
  returnTime: setting(process.env.AWAY_VACATION_RETURN_TIME) || undefined,
  keepAwake: ka,
  autoAwayMinutes,
  now: Date.now,
  sleep: net.sleep,
  write: (line) => void process.stdout.write(line),
});

away.resume();
// Only on OSes that can report idle time; a null reading just skips that tick, a failed tick is logged, never fatal.
if (autoAwayMinutes > 0 && (process.platform === "win32" || process.platform === "darwin")) {
  setInterval(() => void away.autoAway().catch((e: Error) => console.error(`away-mode: auto-away failed: ${e.message}`)), 30_000).unref();
}
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (line.trim()) void away.handle(line);
}
