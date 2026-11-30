// Turn away mode on after N idle minutes. Shaped like keepawake-tick.ts: one closure per server, called every 30 s.
import { withStore } from "./store.ts";
import type { Ctx } from "./tools.ts";
import { clock, resolveUntil } from "./when.ts";

export interface AutoTick {
  minutes: number; // 0 = off
  idleMs(): number | null; // null = unknown, never triggers
  /** Is any project (this one included) away right now? */
  anyAway(): boolean;
  start(): Promise<unknown>;
}

/**
 * Armed while the user has been active. Crossing the threshold starts away once and disarms;
 * it re-arms only when idle drops below the threshold again (real input), so ending away
 * while the PC is still idle never switches it straight back on. An away project disarms too.
 */
export function autoAwayTick(t: AutoTick): () => Promise<void> {
  let armed = true;
  return async () => {
    const idle = t.idleMs();
    if (!(t.minutes > 0) || idle === null) return;
    if (idle < t.minutes * 60_000) { armed = true; return; }
    if (!armed) return;
    armed = false;
    if (!t.anyAway()) await t.start();
  };
}

/** Doctor line: nothing when off, a warning where the OS gives no idle reading. */
export const autoAwayLine = (minutes: number, idle: () => number | null): string[] =>
  minutes > 0 ? [idle() === null ? "! auto-away: not supported on this OS" : `auto-away: after ${minutes} idle minutes`] : [];

export const anyAway = (dir: string, now: number): boolean =>
  withStore(dir, now, (s) => Object.values(s.projects).some((p) => p.awayUntil > now));

/** The same steps as set_away with the default end, then tell Teams and Claude. */
export async function startAuto(c: Ctx, minutes: number, channel: (content: string, meta: Record<string, string>) => void): Promise<void> {
  const now = c.deps.now();
  const until = resolveUntil({}, now, c.deps.hours, c.deps.returnTime);
  for (const note of c.startAway(until)) await c.say(note, "recap");
  c.startPolling();
  channel(`Away Mode turned on automatically after ${minutes} idle minutes, until ${clock(until, now)}; use ask and notify.`, { kind: "away" });
  await c.say(`Turned on automatically after ${minutes} idle minutes.`);
}
