import { createHash } from 'node:crypto';
import { z } from 'zod';
import { peerGroupKey, waitLoops, waitNotices, type FerretWait, type WaitNotice } from './wait-list.ts';
import type { WardenSessionView } from './types.ts';

/** Each episode has a durable token and its written-down sends; each open wait has one receipt entry of its own. */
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
/**
 * A wait is told ONCE per kind of notice however it was routed: the plain route's `lead` and the peer route's `top` are
 * both "a lead was told", so a wait whose lineage changes between sweeps is never told twice under another route's id.
 */
const kindOf = (step: string): string => (step === 'top' ? 'lead' : step);
const doneWord = (step: string, member: string): string => `done:${kindOf(step)}:${member}`;
/** Where one wait's (or loop's) receipts live: its own entry, the same for every route that names it. */
const toldKey = (member: string): string => JSON.stringify(['told', member]);
const PENDING = /^(nudge|lead|top|cycle)@/;
interface Written {
  /** The episode entry that holds the word (its first word is the token the send id is made from). */
  readonly holder: string;
  readonly step: string;
  readonly send: ReturnType<typeof PendingSchema.safeParse>;
}
/** `refused`: Mailbox kept nothing under this id. `unknown`: it may have arrived. */
type WaitSendOutcome = 'sent' | 'refused' | 'unknown' | 'offline';
export interface WaitListSnapshot {
  readonly waits: readonly FerretWait[];
  readonly fleet: readonly WardenSessionView[];
}
export interface WaitListPorts {
  /** Fresh connectivity check before claiming or sending a notice to a ferret. */
  offlineNow?(): Promise<boolean>;
  read(): Promise<WaitListSnapshot | undefined>;
  allowed(): Promise<boolean>;
  held(id: string): Promise<string | undefined>;
  mask(message: string): Promise<string>;
  send(to: string, message: string, sendId: string): Promise<WaitSendOutcome>;
  unled(message: string): void;
  readonly memory: { read(): Promise<unknown>; write(value: WaitMemory): Promise<void> };
  token(): string;
  nowMs(): number;
}

/**
 * Mailbox keeps ONE message per recipient and send id and answers a repeat as delivered without keeping it, so an id
 * names one recipient and one set of waits. A different set can never be confirmed by an older message's receipt.
 */
const sendIdOf = (token: string, step: string, to: string, members: readonly string[]): string =>
  `warden-wait-${token}-${step}-${createHash('sha256')
    .update(JSON.stringify([to, [...members].sort()]))
    .digest('hex')
    .slice(0, 16)}`;

/** A fresh plan for the members nobody has written down or been told; a replay repeats a written-down send exactly. */
interface Plan {
  readonly members: readonly string[];
  readonly replay: boolean;
  readonly holder: string;
}

/**
 * One sweep at a time. A send is written down BEFORE it is made. No owner fallback.
 *
 * A written-down send with no answer may have arrived, so it is only ever replayed EXACTLY (same recipient, same waits,
 * same id), once all its waits are due for that recipient again. Until then, and for good if one of them closed, none of
 * its waits is named anywhere else, by ANY route: receipts and written-down sends are looked up per wait, never per
 * route. Only a FRESH send (never attempted) that Warden or Mailbox provably refused is forgotten; a replay and every other failure stay written down.
 */
export class WardenWaitList {
  private looking = false;
  private memory: WaitMemory = {};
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

  private told(step: string, member: string): boolean {
    return (this.memory[toldKey(member)] ?? []).includes(doneWord(step, member));
  }

  /** Every send written down in any episode, whichever route wrote it. */
  private written(): readonly Written[] {
    return Object.entries(this.memory).flatMap(([holder, words]) =>
      words.flatMap(word => {
        const step = PENDING.exec(word)?.[1];
        return step === undefined
          ? []
          : [{ holder, step, send: PendingSchema.safeParse(safeJson(word.slice(step.length + 1))) }];
      }),
    );
  }

  private async save(update: Readonly<Record<string, readonly string[]>>): Promise<void> {
    this.memory = {
      ...this.memory,
      ...Object.fromEntries(Object.entries(update).map(([key, words]) => [key, [...words]])),
    };
    await this.ports.memory.write(this.memory);
  }

  private async once(): Promise<void> {
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return;
    if (!(await this.ports.allowed())) return;
    const snapshot = await this.ports.read();
    if (snapshot === undefined) return;
    const notices = waitNotices(snapshot.waits, snapshot.fleet, this.ports.nowMs());
    const raw = await this.ports.memory.read();
    const loops = waitLoops(snapshot.waits).map(loop => JSON.stringify(['cycle', loop.map(wait => wait.key).sort()]));
    // Deadlines or holds do not close an episode: only the disappearance of its open wait does.
    const keys = new Set([
      ...snapshot.waits.flatMap(wait => [wait.key, toldKey(wait.key), peerGroupKey(wait.to)]),
      ...loops.flatMap(key => [key, toldKey(key)]),
    ]);
    const stored = MemorySchema.parse(raw);
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return;
    this.memory = Object.fromEntries(Object.entries(stored).filter(([key]) => keys.has(key)));
    if (Object.keys(this.memory).length !== Object.keys(stored).length) await this.ports.memory.write(this.memory);
    for (const notice of notices) {
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return;
      const entry = this.memory[notice.key] ?? [this.ports.token()];
      const untold = notice.members.filter(member => !this.told(notice.step, member));
      if (untold.length === 0) continue;
      if (notice.to === undefined) {
        const logged = `unled:${notice.step}`;
        if (entry.includes(logged)) continue;
        const message = await this.ports.mask(notice.message);
        if ((await this.ports.offlineNow?.().catch(() => false)) === true) return;
        await this.save({ [notice.key]: [...entry, logged] });
        this.ports.unled(message);
        continue;
      }
      const written = this.written().filter(each => kindOf(each.step) === kindOf(notice.step));
      // A written-down send that does not read could have named anyone: nothing more is planned for this kind of step.
      if (!written.every(each => each.send.success)) continue;
      const claimed = new Set(written.flatMap(each => (each.send.success ? each.send.data[1] : [])));
      const replays = written.flatMap(each =>
        each.send.success &&
        each.step === notice.step &&
        each.send.data[0] === notice.to &&
        each.send.data[1].every(member => untold.includes(member))
          ? [{ members: each.send.data[1], replay: true, holder: each.holder }]
          : [],
      );
      const fresh = untold.filter(member => !claimed.has(member));
      const plans: readonly Plan[] =
        fresh.length === 0 ? replays : [...replays, { members: fresh, replay: false, holder: notice.key }];
      for (const plan of plans) await this.tell(notice, notice.to, plan, this.memory[plan.holder] ?? entry);
    }
  }

  private async tell(notice: WaitNotice, to: string, plan: Plan, entry: readonly string[]): Promise<void> {
    if ((await this.ports.held(to)) !== undefined) return;
    const message = await this.ports.mask(notice.compose(plan.members));
    const word = `${notice.step}@${JSON.stringify([to, plan.members])}`;
    const others = entry.filter(each => each !== word);
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return;
    const previous = { ...this.memory };
    await this.save({ [plan.holder]: [...others, word] });
    // Re-read after asynchronous work: a freed wait, working target, dead lead or held screen is left alone, and so is a
    // changed member set (never a closed card's words).
    const now = await this.ports.read();
    const again =
      now === undefined || !(await this.ports.allowed())
        ? undefined
        : waitNotices(now.waits, now.fleet, this.ports.nowMs()).find(
            candidate => candidate.key === notice.key && candidate.step === notice.step && candidate.to === to,
          );
    const accounted = (member: string): boolean =>
      this.told(notice.step, member) ||
      this.written().some(
        each => kindOf(each.step) === kindOf(notice.step) && each.send.success && each.send.data[1].includes(member),
      );
    const stands =
      again !== undefined &&
      (await this.ports.held(to)) === undefined &&
      plan.members.every(member => again.members.includes(member)) &&
      // A fresh plan is everything due: a wait that just joined is named with the others on the next look.
      (plan.replay || again.members.every(member => plan.members.includes(member) || accounted(member)));
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) {
      this.memory = previous;
      await this.ports.memory.write(previous).catch(() => undefined);
      return;
    }
    const outcome = stands
      ? await this.ports.send(to, message, sendIdOf(entry[0]!, notice.step, to, plan.members))
      : undefined;
    if (outcome === 'offline') {
      this.memory = previous;
      await this.ports.memory.write(previous).catch(() => undefined);
      return;
    }
    if (outcome === 'sent')
      await this.save({
        [plan.holder]: others,
        ...Object.fromEntries(
          plan.members.map(member => [
            toldKey(member),
            [...(this.memory[toldKey(member)] ?? ['told']), doneWord(notice.step, member)],
          ]),
        ),
      });
    // Only a fresh send nothing has ever attempted is forgotten (a stale look, a hold, or a refusal Mailbox proved), so a
    // fresh look plans again. A replay stays written down whatever this attempt did: an earlier one may have arrived.
    else if (!plan.replay && outcome !== 'unknown') await this.save({ [plan.holder]: others });
  }
}
