import { z } from 'zod';
import { peerGroupKey, waitLoops, waitNotices, type FerretWait } from './wait-list.ts';
import type { WardenSessionView } from './types.ts';

/** Each episode has a durable token, pending step recipients, and confirmed step receipts. */
const MemorySchema = z.record(z.string(), z.array(z.string()).min(1));
type WaitMemory = z.infer<typeof MemorySchema>;
/** The send a step has written down before making it: its recipient and the members it names. */
const PendingSchema = z.tuple([z.string(), z.array(z.string()).min(1)]);
const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
export interface WaitListSnapshot {
  readonly waits: readonly FerretWait[];
  readonly fleet: readonly WardenSessionView[];
}
export interface WaitListPorts {
  read(): Promise<WaitListSnapshot | undefined>;
  allowed(): Promise<boolean>;
  held(id: string): Promise<string | undefined>;
  mask(message: string): Promise<string>;
  send(to: string, message: string, sendId: string): Promise<boolean>;
  unled(message: string): void;
  readonly memory: { read(): Promise<unknown>; write(value: WaitMemory): Promise<void> };
  token(): string;
  nowMs(): number;
}

/** One sweep at a time. A pending receipt replays the SAME Mailbox id after a crash. No owner fallback. */
export class WardenWaitList {
  private looking = false;
  constructor(private readonly ports: WaitListPorts) {}

  async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      await this.once();
    } finally {
      this.looking = false;
    }
  }

  private async once(): Promise<void> {
    if (!(await this.ports.allowed())) return;
    const snapshot = await this.ports.read();
    if (snapshot === undefined) return;
    const notices = waitNotices(snapshot.waits, snapshot.fleet, this.ports.nowMs());
    const raw = await this.ports.memory.read();
    const memory = MemorySchema.parse(raw);
    // Deadlines or holds do not close an episode: only the disappearance of its open wait does.
    const keys = new Set([
      ...snapshot.waits.flatMap(wait => [wait.key, peerGroupKey(wait.to)]),
      ...waitLoops(snapshot.waits).map(loop => JSON.stringify(['cycle', loop.map(wait => wait.key).sort()])),
    ]);
    let current = Object.fromEntries(Object.entries(memory).filter(([key]) => keys.has(key)));
    if (Object.keys(current).length !== Object.keys(memory).length) await this.ports.memory.write(current);
    for (const notice of notices) {
      const entry = current[notice.key] ?? [this.ports.token()];
      const doneWord = (member: string): string => `done:${notice.step}:${member}`;
      const unnamed = notice.members.filter(member => !entry.includes(doneWord(member)));
      if (unnamed.length === 0) continue;
      if (notice.to === undefined) {
        const logged = `unled:${notice.step}`;
        if (entry.includes(logged)) continue;
        const message = await this.ports.mask(notice.message);
        current = { ...current, [notice.key]: [...entry, logged] };
        await this.ports.memory.write(current);
        this.ports.unled(message);
        continue;
      }
      // A step's send is written down BEFORE it is made: its recipient and the members it names. A crash replays that send
      // (same Mailbox id, same recipient, only the members still open) and never plans another until it is confirmed.
      const prefix = `${notice.step}@`;
      const stored = entry.find(word => word.startsWith(prefix));
      let replay: readonly string[] | undefined;
      if (stored !== undefined) {
        const parsed = PendingSchema.safeParse(safeJson(stored.slice(prefix.length)));
        // A pending send that does not read, or that is pinned to another recipient, is never re-planned or duplicated.
        if (!parsed.success || parsed.data[0] !== notice.to) continue;
        replay = parsed.data[1];
      }
      const others = entry.filter(word => word !== stored);
      let names = replay === undefined ? unnamed : replay.filter(member => notice.members.includes(member));
      if (replay !== undefined && names.length === 0 && replay.every(member => !keys.has(member))) {
        // Every wait the unconfirmed send named has closed: there is nothing left to say, so it no longer blocks the step.
        current = { ...current, [notice.key]: others };
        await this.ports.memory.write(current);
        continue;
      }
      if ((await this.ports.held(notice.to)) !== undefined) continue;
      const spent = entry.filter(word => word.startsWith(`done:${notice.step}:`)).length;
      const sendId = `warden-wait-${entry[0]!}-${notice.step}${spent === 0 ? '' : `-${spent}`}`;
      for (let attempt = 0; attempt < 3 && names.length > 0; attempt += 1) {
        const message = await this.ports.mask(notice.compose(names));
        const pending = `${prefix}${JSON.stringify([notice.to, replay ?? names])}`;
        current = { ...current, [notice.key]: [...others, pending] };
        await this.ports.memory.write(current);
        // Re-read after asynchronous work: a freed wait, working target, dead lead or held screen is left alone, and so is a
        // changed member set (never a closed card's words): a new plan re-plans it on the next look.
        const fresh = await this.ports.read();
        if (fresh === undefined || !(await this.ports.allowed())) break;
        const again = waitNotices(fresh.waits, fresh.fleet, this.ports.nowMs()).find(
          candidate => candidate.key === notice.key && candidate.step === notice.step && candidate.to === notice.to,
        );
        const now =
          again === undefined
            ? []
            : (replay ?? again.members.filter(member => !entry.includes(doneWord(member)))).filter(member =>
                again.members.includes(member),
              );
        if ((await this.ports.held(notice.to)) !== undefined) break;
        if (now.length === names.length && now.every(member => names.includes(member))) {
          if (!(await this.ports.send(notice.to, message, sendId))) break;
          current = { ...current, [notice.key]: [...others, ...names.map(doneWord)] };
          await this.ports.memory.write(current);
          break;
        }
        if (replay === undefined) {
          // Nothing was sent: forget the plan so the next look makes a fresh one.
          current = { ...current, [notice.key]: others };
          await this.ports.memory.write(current);
          break;
        }
        names = now;
      }
    }
  }
}
