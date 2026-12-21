import { createHash } from 'node:crypto';
import { z } from 'zod';
import { peerGroupKey, waitLoops, waitNotices, type FerretWait, type WaitNotice } from './wait-list.ts';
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
const doneWord = (step: string, member: string): string => `done:${step}:${member}`;
/** Whether this remembered word already accounts for the member at this step: told, or in a send still written down. */
const covers = (word: string, step: string, member: string): boolean => {
  if (word === doneWord(step, member)) return true;
  if (!word.startsWith(`${step}@`)) return false;
  const send = PendingSchema.safeParse(safeJson(word.slice(step.length + 1)));
  return send.success && send.data[1].includes(member);
};
/** `refused`: Mailbox kept nothing under this id. `unknown`: it may have arrived. */
type WaitSendOutcome = 'sent' | 'refused' | 'unknown';
export interface WaitListSnapshot {
  readonly waits: readonly FerretWait[];
  readonly fleet: readonly WardenSessionView[];
}
export interface WaitListPorts {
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

/**
 * One sweep at a time. A send is written down BEFORE it is made. No owner fallback.
 *
 * A written-down send with no answer may have arrived, so it is only ever replayed EXACTLY (same recipient, same waits,
 * same id), once all its waits are due for that recipient again. Until then, and for good if one of them closed, none of
 * its waits is named anywhere else. A send Mailbox refused arrived nowhere and is forgotten.
 */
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
    let memory: WaitMemory = MemorySchema.parse(raw);
    // Deadlines or holds do not close an episode: only the disappearance of its open wait does.
    const keys = new Set([
      ...snapshot.waits.flatMap(wait => [wait.key, peerGroupKey(wait.to)]),
      ...waitLoops(snapshot.waits).map(loop => JSON.stringify(['cycle', loop.map(wait => wait.key).sort()])),
    ]);
    const open = Object.fromEntries(Object.entries(memory).filter(([key]) => keys.has(key)));
    if (Object.keys(open).length !== Object.keys(memory).length) await this.ports.memory.write(open);
    memory = open;
    for (const notice of notices) {
      const entry = memory[notice.key] ?? [this.ports.token()];
      const save = async (words: readonly string[]): Promise<void> => {
        memory = { ...memory, [notice.key]: [...words] };
        await this.ports.memory.write(memory);
      };
      const untold = notice.members.filter(member => !entry.includes(doneWord(notice.step, member)));
      if (untold.length === 0) continue;
      if (notice.to === undefined) {
        const logged = `unled:${notice.step}`;
        if (entry.includes(logged)) continue;
        const message = await this.ports.mask(notice.message);
        await save([...entry, logged]);
        this.ports.unled(message);
        continue;
      }
      const prefix = `${notice.step}@`;
      const written = entry
        .filter(word => word.startsWith(prefix))
        .map(word => PendingSchema.safeParse(safeJson(word.slice(prefix.length))));
      // A written-down send that does not read could have named anyone: nothing more is planned for this step.
      if (!written.every(send => send.success)) continue;
      const claimed = new Set(written.flatMap(send => send.data[1]));
      const replays = written
        .map(send => send.data)
        .filter(([to, members]) => to === notice.to && members.every(member => untold.includes(member)))
        .map(([, members]) => ({ members, replay: true }));
      const fresh = untold.filter(member => !claimed.has(member));
      const plans = fresh.length === 0 ? replays : [...replays, { members: fresh, replay: false }];
      for (const plan of plans) await this.tell(notice, notice.to, plan, memory[notice.key] ?? entry, save);
    }
  }

  private async tell(
    notice: WaitNotice,
    to: string,
    plan: { readonly members: readonly string[]; readonly replay: boolean },
    entry: readonly string[],
    save: (words: readonly string[]) => Promise<void>,
  ): Promise<void> {
    if ((await this.ports.held(to)) !== undefined) return;
    const message = await this.ports.mask(notice.compose(plan.members));
    const word = `${notice.step}@${JSON.stringify([to, plan.members])}`;
    const others = entry.filter(each => each !== word);
    await save([...others, word]);
    // Re-read after asynchronous work: a freed wait, working target, dead lead or held screen is left alone, and so is a
    // changed member set (never a closed card's words).
    const now = await this.ports.read();
    const again =
      now === undefined || !(await this.ports.allowed())
        ? undefined
        : waitNotices(now.waits, now.fleet, this.ports.nowMs()).find(
            candidate => candidate.key === notice.key && candidate.step === notice.step && candidate.to === to,
          );
    const stands =
      again !== undefined &&
      (await this.ports.held(to)) === undefined &&
      plan.members.every(member => again.members.includes(member)) &&
      // A fresh plan is everything due: a wait that just joined is named with the others on the next look.
      (plan.replay ||
        again.members.every(
          member => plan.members.includes(member) || entry.some(each => covers(each, notice.step, member)),
        ));
    const outcome = stands
      ? await this.ports.send(to, message, sendIdOf(entry[0]!, notice.step, to, plan.members))
      : undefined;
    if (outcome === 'sent') await save([...others, ...plan.members.map(member => doneWord(notice.step, member))]);
    // Nothing was sent, or Mailbox refused it: a fresh look plans again. An unanswered replay stays written down.
    else if (outcome === 'refused' || (outcome === undefined && !plan.replay)) await save(others);
  }
}
