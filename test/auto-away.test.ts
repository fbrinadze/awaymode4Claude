// v1.5.0 Part B: auto-away after N idle minutes (fake idle clock, FakeAdapter, no real ffi).
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAway } from "../plugin/server/away.ts";
import type { Json } from "../plugin/server/mcp.ts";
import { projectKey } from "../plugin/server/project.ts";
import { anyAway } from "../plugin/server/auto-away.ts";
import { isAway, load } from "../plugin/server/state.ts";
import { decide } from "../plugin/hooks/hook.ts";
import { readStore, withStore } from "../plugin/server/store.ts";
import { FakeAdapter } from "./fake-adapter.ts";

const T = Date.parse("2026-11-26T18:00:00Z");
const MIN = 60_000;
const read = (p: string) => readFileSync(join(import.meta.dir, p), "utf8");

function setup(minutes: number, idle: { ms: number | null }, dir = mkdtempSync(join(tmpdir(), "away-")), clock = { t: T }, key = "/a") {
  withStore(dir, T, (s) => void (s.me = "user-1"));
  const out: Json[] = [];
  const adapter = new FakeAdapter("user-1");
  const away = createAway({
    adapter, dir, key: projectKey(key), project: key.slice(1), hours: 9, waitMinutes: 60, autoAwayMinutes: minutes, idleMs: () => idle.ms,
    now: () => clock.t, sleep: () => new Promise(() => {}), write: (l) => void out.push(JSON.parse(l)),
  });
  let id = 0;
  const tool = (name: string, args: Json) =>
    away.handle(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }));
  const on = () => isAway(load(dir, projectKey(key)), clock.t);
  const channel = () => out.filter((m) => m.method === "notifications/claude/channel") as any[];
  const events = () => channel().map((m) => m.params.meta.kind);
  return { away, tool, adapter, on, events, channel, idle, clock, dir };
}

test("off (0) never triggers", async () => {
  const s = setup(0, { ms: 999 * MIN });
  await s.away.autoAway();
  expect(s.on()).toBe(false);
});

test("9 idle minutes at a 10 minute setting does not trigger; 10 triggers once", async () => {
  const s = setup(10, { ms: 9 * MIN });
  await s.away.autoAway();
  expect(s.on()).toBe(false);
  s.idle.ms = 10 * MIN;
  await s.away.autoAway(); await s.away.autoAway();
  expect(s.on()).toBe(true);
  expect(s.adapter.sent.filter((m) => m.includes("Turned on automatically after 10 idle minutes."))).toHaveLength(1);
});

test("uses the default away_hours end", async () => {
  const s = setup(10, { ms: 10 * MIN });
  await s.away.autoAway();
  expect(load(s.dir, projectKey("/a")).awayUntil).toBe(T + 9 * 3_600_000);
});

test("already away does not trigger", async () => {
  const s = setup(10, { ms: 30 * MIN });
  await s.tool("set_away", { on: true, minutes: 60 });
  const sent = s.adapter.sent.length;
  await s.away.autoAway();
  expect(s.adapter.sent.length).toBe(sent);
  expect(s.events()).not.toContain("away");
});

test("another project away does not trigger", async () => {
  const dir = mkdtempSync(join(tmpdir(), "away-")), clock = { t: T };
  const a = setup(10, { ms: 30 * MIN }, dir, clock, "/a"), b = setup(10, { ms: 30 * MIN }, dir, clock, "/b");
  await b.tool("set_away", { on: true, minutes: 60 });
  await a.away.autoAway();
  expect(a.on()).toBe(false);
});

test("after back from Teams while still idle, it stays off until idle drops below the threshold", async () => {
  const s = setup(10, { ms: 10 * MIN });
  await s.away.autoAway();
  expect(s.on()).toBe(true);
  s.adapter.reply("back", s.clock.t);
  await s.away.pollOnce();
  expect(s.on()).toBe(false);
  await s.away.autoAway();
  expect(s.on()).toBe(false); // still idle: no re-trigger
  s.idle.ms = 1 * MIN; await s.away.autoAway(); // real input
  s.idle.ms = 11 * MIN; await s.away.autoAway();
  expect(s.on()).toBe(true);
});

test("set_away off while still idle does not re-trigger either", async () => {
  const s = setup(10, { ms: 10 * MIN });
  await s.away.autoAway();
  await s.tool("set_away", { on: false });
  await s.away.autoAway();
  expect(s.on()).toBe(false);
});

test("Claude gets a channel event with kind=away", async () => {
  const s = setup(10, { ms: 10 * MIN });
  await s.away.autoAway();
  expect(s.events()).toEqual(["away"]);
  expect(s.channel()[0].params.content).toContain("turned on automatically after 10 idle minutes");
});

test("idleMs returning null never triggers", async () => {
  const s = setup(10, { ms: null });
  await s.away.autoAway();
  expect(s.on()).toBe(false);
});

test("the instructions describe kind=away", () => {
  expect(read("../plugin/server/instructions.ts")).toContain("kind=away");
});

test("manifest has auto_away_minutes in userConfig and env", () => {
  const plugin = JSON.parse(read("../plugin/.claude-plugin/plugin.json"));
  expect(plugin.userConfig.auto_away_minutes).toMatchObject({ type: "number", default: 0, min: 0, max: 240 });
  expect(plugin.mcpServers.away.env.AWAY_AUTO_AWAY_MINUTES).toBe("${user_config.auto_away_minutes}");
});

test("install.ps1 has -AutoAwayMinutes saved only when passed, and keeps CRLF", () => {
  const ps = read("../setup/install.ps1");
  expect(ps).toContain("[int]$AutoAwayMinutes");
  expect(ps).not.toMatch(/\$AutoAwayMinutes\s*=\s*\d/);
  expect(ps).toContain('$PSBoundParameters.ContainsKey("AutoAwayMinutes")');
  expect(ps.split("\n").slice(0, -1).every((l) => l.endsWith("\r"))).toBe(true);
});

test("an auto start still demands the finished note at the next Stop", async () => {
  const s = setup(10, { ms: 10 * MIN });
  await s.away.autoAway();
  const p = readStore(s.dir, T).projects[projectKey("/a")]!;
  const r = decide({ hook_event_name: "Stop", stop_hook_active: false }, { ...p }, T + MIN);
  expect(JSON.parse(r.stdout!)).toMatchObject({ decision: "block" });
});

test("anyAway only reads: it never rewrites the state file", () => {
  const s = setup(10, { ms: 0 });
  const f = join(s.dir, "state.json");
  utimesSync(f, 1, 1);
  expect(anyAway(s.dir, T)).toBe(false);
  expect(statSync(f).mtimeMs).toBe(1000);
});

test("idleMs gives null on an OS with no idle reading (and never loads ffi there)", async () => {
  const { idleMs } = await import("../plugin/server/idle.ts");
  expect(idleMs("linux")).toBeNull();
});
