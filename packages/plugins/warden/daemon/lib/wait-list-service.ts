import { z } from 'zod';
import { waitGroupKey, waitLoops, waitNotices, type FerretWait } from './wait-list.ts';
import type { WardenSessionView } from './types.ts';

/** Each episode has a durable token, pending step recipients, and confirmed step receipts. */
const MemorySchema = z.record(z.string(), z.array(z.string()).min(1));
type WaitMemory = z.infer<typeof MemorySchema>;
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
      ...snapshot.waits.map(wait => waitGroupKey(wait.to)),
      ...waitLoops(snapshot.waits).map(loop => JSON.stringify(['cycle', loop.map(wait => wait.key).sort()])),
    ]);
    let current = Object.fromEntries(Object.entries(memory).filter(([key]) => keys.has(key)));
    if (Object.keys(current).length !== Object.keys(memory).length) await this.ports.memory.write(current);
    for (const notice of notices) {
      const entry = current[notice.key] ?? [this.ports.token()];
      const done = `done:${notice.step}`;
      if (entry.includes(done)) continue;
      if (notice.to === undefined) {
        const logged = `unled:${notice.step}`;
        if (entry.includes(logged)) continue;
        const message = await this.ports.mask(notice.message);
        current = { ...current, [notice.key]: [...entry, logged] };
        await this.ports.memory.write(current);
        this.ports.unled(message);
        continue;
      }
      const pending = `${notice.step}:${notice.to}`;
      // A pending send is pinned to its original recipient: a lineage change cannot duplicate it elsewhere.
      if (entry.some(word => word.startsWith(`${notice.step}:`) && word !== pending)) continue;
      if ((await this.ports.held(notice.to)) !== undefined) continue;
      const message = await this.ports.mask(notice.message);
      const attempted = entry.includes(pending) ? entry : [...entry, pending];
      current = { ...current, [notice.key]: attempted };
      await this.ports.memory.write(current);
      // Re-read after asynchronous work: a freed wait, working target, dead lead or held screen is left alone.
      const fresh = await this.ports.read();
      if (fresh === undefined || !(await this.ports.allowed())) continue;
      const still = waitNotices(fresh.waits, fresh.fleet, this.ports.nowMs()).some(
        candidate => candidate.key === notice.key && candidate.step === notice.step && candidate.to === notice.to,
      );
      if (!still || (await this.ports.held(notice.to)) !== undefined) continue;
      if (!(await this.ports.send(notice.to, message, `warden-wait-${entry[0]!}-${notice.step}`))) continue;
      current = { ...current, [notice.key]: [...attempted, done] };
      await this.ports.memory.write(current);
    }
  }
}
