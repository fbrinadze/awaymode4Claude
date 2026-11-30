import type { Adapter, Kind } from "./adapters/adapter.ts";
import type { Routed } from "./dispatch.ts";
import { createServer, type Json, type Tool } from "./mcp.ts";
import { MIN_DELAY, pollLoop } from "./poll.ts";
import { parseCheckins, sendCheckin } from "./checkin.ts";
import { adopt, drainOwned, makeAct } from "./deliver.ts";
import { inboxLoop } from "./inbox-loop.ts";
import { isLaptop, keepAwake, type KeepAwake } from "./keepawake.ts";
import { keepAwakeTick } from "./keepawake-tick.ts";
import { LEASE_MS } from "./lease.ts";
import { pollCycle, sweepExpired } from "./poller.ts";
import { beginAway, endedAtTerminal, endProject, type EndReason } from "./recap.ts";
import { createRelay } from "./relay.ts";
import { redact } from "./sensitive.ts";
import { isAway, load, permCutoff, tagOf, type State, updateView } from "./state.ts";
import { type Ctx, makeTools } from "./tools.ts";

export interface Deps {
  adapter: Adapter;
  /** More tools that need the shared context (setup). */
  extraTools?: (ctx: Ctx) => Tool[];
  dir: string;
  /** This server's project key (projectKey of its folder); "default" in tests. */
  key?: string;
  project: string;
  hours: number;
  waitMinutes: number; returnTime?: string; checkins?: string; // weekday "until" lands here (default "9:00")
  /** Patterns approved only at the terminal (never_relay). */
  neverRelay?: string[];
  /** With no reply after waitMinutes: park the task, or continue safely. */
  endOfDay?: "park" | "safest";
  instance?: string; // this server's instance token (tests inject one)
  sessions?: "several" | "one"; replyRouting?: boolean; // "one" hands over between projects; replyRouting: a quoted reply picks its project
  keepAwake?: KeepAwake; isLaptop?: () => boolean; // tests inject fakes
  now(): number;
  sleep(ms: number): Promise<void>;
  write(line: string): void;
}

const CAP = 1200;
const INSTRUCTIONS = [
  "Away Mode relays to the user over Microsoft Teams while they are away from the terminal.",
  "Use set_away when the user says they are stepping away (pass minutes, or at as the clock time they said; the server resolves it) or are back.",
  "While away: ask questions with the ask tool instead of AskUserQuestion; when a task finishes, notify type=finished",
  "with a two or three line summary; when stuck or failing, notify type=error.",
  "Their messages arrive as channel events. kind=answer carries the question_id of an earlier ask;",
  "kind=instruction is a new instruction from the user; kind=back means away mode ended (from Teams, by time, or moved to another project): stop using ask and work at the terminal.",
  "Never ask for passwords, keys, tokens or other secrets through ask or notify. Tell the user to return to the terminal.",
].join(" ");

export function createAway(d: Deps) {
  let polling = false, lastTick = d.now(), quietUntil = 0;
  const key = d.key ?? "default";
  const instance = d.instance ?? crypto.randomUUID();
  const times = parseCheckins(d.checkins);
  const keepTick = keepAwakeTick({ dir: d.dir, instance, now: d.now, ka: d.keepAwake ?? keepAwake(), isLaptop: d.isLaptop ?? (() => isLaptop()), say: (t) => say(t) });

  // ponytail: pending permissions expire after wait_minutes (not on vacation) because Claude Code never
  // says when the terminal answered first. Upgrade if it ever sends a cancel notification.
  function current(): State {
    const s = load(d.dir, key);
    const cutoff = permCutoff(d.now(), d.waitMinutes, s.vacation);
    s.permissions = s.permissions.filter((p) => p.at > cutoff);
    return s;
  }
  /** Read, change and write in one locked call, so hooks and other servers can't be clobbered. */
  const update = (fn: (s: State) => void): State => updateView(d.dir, key, d.now(), d.waitMinutes, fn);
  const away = () => isAway(current(), d.now());
  const announce = (name: string, text: string, kind: Kind = "reply", code?: string) => {
    const full = redact(`[${name ? `Claude · ${name}` : "Claude"}] ${text}`);
    return d.adapter.send(full.length > CAP ? `${full.slice(0, CAP - 1)}…` : full, { project: name, kind, ...(code && { code: redact(code) }) });
  };
  const say = (text: string, kind?: Kind, code?: string) => announce(d.project, text, kind, code);
  const cancel = (r: "expired" | "handover") => channel(`Away mode ${r === "handover" ? "moved to another project" : "time ran out"}: `
    + "questions and approvals still open in Teams are cancelled. Ask at the terminal.", { kind: "back" });
  const life = { dir: d.dir, key, instance, now: d.now, sessions: d.sessions, cancel };
  const end = (reason: EndReason) => endProject(life, reason);
  const poller = () => ({ dir: d.dir, key, instance, now: d.now, adapter: d.adapter, replyRouting: d.replyRouting, waitMinutes: d.waitMinutes, deliverLocal: (r: Routed) => act(r.action), announce });

  function startPolling(): void {
    if (polling) return;
    polling = true;
    const fail = (what: string) => (e: Error) => console.error(`away-mode: ${what} failed: ${e.message}`);
    void pollLoop({ fetch: pollOnce, away, sleep: d.sleep })
      .then(() => sweepExpired(poller()))
      .catch(fail("expiry"))
      .finally(() => void (polling = false));
    void inboxLoop({ away, sweep: () => sweepExpired(poller()), drain: drainMine, sleep: d.sleep, delay: MIN_DELAY, fail });
  }

  /** Owner only. Away is re-checked before each item, so nothing is acted on after `back`. */
  async function drainMine(): Promise<void> {
    const ended = endedAtTerminal(life);
    if (ended) await say(ended, "recap");
    // A process that slept woke up stale together with its owner: hold off adopting for one full lease.
    const t = d.now();
    if (t - lastTick > LEASE_MS) quietUntil = t + LEASE_MS;
    lastTick = t;
    if (t >= quietUntil) adopt(d.dir, key, instance, t);
    for (const a of drainOwned(d.dir, key, instance, d.now())) if (away()) await act(a);
    try { const p = away() ? sendCheckin({ dir: d.dir, key, instance, times, waitMinutes: d.waitMinutes, now: d.now }, (x) => say(x, "checkin")) : null; if (p) await p; }
    finally { await keepTick(); } // a failed send must not skip it
  }

  async function pollOnce(): Promise<number> {
    await relay.sweepTimeouts();
    await relay.drainOutbox();
    await drainMine();
    return pollCycle(poller());
  }

  async function answer(id: string, text: string): Promise<void> {
    const q = current().questions.find((x) => x.id === id);
    if (!q) return;
    update((s) => void (s.questions = s.questions.filter((x) => x.id !== id)));
    const n = Number(text);
    const picked = Number.isInteger(n) ? q.options[n - 1] : undefined;
    channel(picked ? `${text} (${picked})` : text, { kind: "answer", question_id: id });
    await say("Got it.");
  }

  function channel(content: string, meta: Record<string, string>): void { server.notify("notifications/claude/channel", { content, meta }); }

  async function onNotification(method: string, p: Json): Promise<void> { if (method === "notifications/claude/channel/permission_request") await relay.onPermissionRequest(p); }

  const act = makeAct({
    dir: d.dir, key, instance, now: d.now, hours: d.hours, returnTime: d.returnTime ?? "9:00", current, update, say, channel, answer,
    notify: (m, p) => server.notify(m, p), end, room: CAP - `[Claude · ${d.project}] `.length,
  });

  const relay = createRelay({
    instance, current, update, say, channel, now: d.now, waitMinutes: d.waitMinutes,
    neverRelay: (d.neverRelay ?? []).map((p) => p.toLowerCase()),
    endOfDay: d.endOfDay ?? "park",
  });

  const ctx = { deps: d, current, update, say, startPolling, startAway: (until: number, vacation?: boolean) => beginAway(life, tagOf(key), until, vacation), endAway: end };
  const server = createServer(
    { name: "away-mode", version: "0.1.0", instructions: INSTRUCTIONS, tools: [...makeTools(ctx), ...(d.extraTools?.(ctx) ?? [])], onNotification },
    d.write,
  );

  return {
    ctx,
    handle: server.handle,
    pollOnce,
    /** After a restart mid-away, pick polling back up. */
    resume: () => (away() ? startPolling() : undefined),
  };
}
