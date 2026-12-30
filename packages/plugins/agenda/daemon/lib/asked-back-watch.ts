import { ASK_REFERENCE_SIGIL, type PendingAsk } from '@ferretry/core-asks/contract/v2';
import { AGENDA_NUDGE_MARK, type NudgeSend } from './turn-nudge.ts';

/**
 * A QUESTION BACK IS NEVER STUCK AND NEVER LOST (the owner: "any feedback will be handed to the ferret, the ferret decides").
 * Words that ask something back leave the item open on its ferret (Asks, `asked-back.ts`). Here is what keeps that from being a hole:
 *
 * - The FIRST turn end after the ferret was handed his question is the one where it has read it. If the item was not answered by then, the ferret is
 *   reminded ONCE, in one line, and that moment starts the clock. Turn ends before it was handed the question count for nothing: a ferret ends a turn at
 *   every letter, and two can pass in a minute.
 * - The first turn end at least {@link BACK_AFTER_REMINDER_MS} after that reminder gives the item back to the owner by itself, with the same options and the
 *   honest line. If the ferret never runs again within {@link NEVER_RUNS_MS}, the sweep gives it back too. A question the ferret was never seen to read
 *   comes back after the same hour counted from when he asked.
 * - The reminder is Agenda's turn-end line: when that is off (the switch, or the ferret's own agenda mode), nothing is sent, and the item comes back all
 *   the same.
 * - A ferret that is STOPPED has not answered and cannot: after the same hour the item comes back too, saying so, with its options as they were; he may
 *   press one or start the ferret.
 *
 * Nothing is kept in this process that cannot be found again: a restart (every update restarts the daemon) finds the open questions in Asks' rows, and the
 * start of the clock in the ledger (the reminder's own send), else in the time of HIS QUESTION, so the hour never begins anew. A restart never sends a third
 * reminder: at most two are ever sent for one question.
 *
 * Pure except {@link AskedBackWatch}, which reads, sends and gives back through its ports.
 */

/** The first turn end this long after the reminder gives the item back. */
export const BACK_AFTER_REMINDER_MS = 10 * 60_000;
/** The ferret did not run again within this long after the reminder (or after his question, when it was never seen to read it): the item comes back. */
export const NEVER_RUNS_MS = 60 * 60_000;
/** How often the sweep looks. */
export const ASKED_BACK_SWEEP_MS = 60_000;
/** How every reminder's send id begins: a send of Agenda's own. */
export const ASKED_BACK_ID_PREFIX = 'agenda-asked-back-';

/** Whether a send carries his question about this item: what the ferret is told when he asks back (`deliveryText`, effect `needs-info`). */
export function carriesQuestion(send: Pick<NudgeSend, 'message' | 'agenda'>, item: string): boolean {
  return (
    !send.agenda &&
    send.message.includes(`answered ${ASK_REFERENCE_SIGIL}${item} (`) &&
    send.message.includes('): needs-info')
  );
}

/** The one line a ferret is reminded with. It starts with the mark, so a turn it starts is never turn-end checked. */
export function askedBackNudgeMessage(items: readonly Pick<PendingAsk, 'id' | 'title'>[], binary: string): string {
  const named = items.map(item => `${ASK_REFERENCE_SIGIL}${item.id} «${item.title}»`).join(', ');
  const first = items[0]?.id ?? 'A1';
  return `${AGENDA_NUDGE_MARK} The owner asked you something on ${named} and waits on your answer. Answer it ON the item: \`${binary} agenda reply ${ASK_REFERENCE_SIGIL}${first} "<your answer>"\` (the question and its options stay as they are), or finish it with \`${binary} agenda done ${ASK_REFERENCE_SIGIL}${first}\` when his words settle it. If you do neither, it goes back to the owner.`;
}

/** What the watch reads and does. */
export interface AskedBackPorts {
  /** The questions back that wait on a ferret's answer (one ferret's, or every one's). */
  readonly pending: (ferret?: string) => Promise<readonly PendingAsk[]>;
  /** The item comes back to the owner with the honest line (`stopped`: the ferret is stopped and could not answer). */
  readonly giveBack: (item: string, seen: string, why?: 'stopped') => Promise<boolean>;
  /** What was sent to the ferret (the ledger). */
  readonly sends: (ferret: string) => Promise<readonly NudgeSend[]>;
  /** Whether the ferret runs now: a stopped (or gone) one answers nothing. */
  readonly running: (ferret: string) => Promise<boolean>;
  /** Whether the reminder may be typed: Agenda's own switch, the ferret's agenda mode, and a ferret that may be spoken to. */
  readonly mayRemind: (ferret: string) => Promise<boolean>;
  /** The send; the same id twice is one message. */
  readonly send: (ferret: string, sendId: string, message: string) => Promise<void>;
  readonly now: () => number;
  readonly failed: (subject: string, error: unknown) => void;
}

/** The most reminders one question ever gets: a restart may send a second, never a third. */
export const MOST_REMINDERS = 2;

/** One question back as the watch keeps it: which ferret and which of its questions (the newest asked-at names it). */
const keyOf = (ask: PendingAsk): string => `${ask.ferret}\n${ask.id}\n${ask.askedAt}`;

/** The send ids of the reminders of one question begin with this, then their number. */
const reminderIdOf = (ask: PendingAsk): string =>
  `${ASKED_BACK_ID_PREFIX}${ask.ferret}-${ask.id}-${String(Date.parse(ask.askedAt))}`;

/** When the reminders of one question were accepted, oldest first: the ledger keeps them across a restart. */
const remindersOf = (sends: readonly NudgeSend[], ask: PendingAsk): readonly number[] =>
  sends
    .filter(send => send.sendId.startsWith(`${reminderIdOf(ask)}-`))
    .map(send => Date.parse(send.acceptedAt))
    .filter(at => !Number.isNaN(at))
    .sort((left, right) => left - right);

export class AskedBackWatch {
  /** When each question's ferret was reminded when the ledger cannot say (the reminder is off, or not yet written): the start of its clock. */
  readonly #reminded = new Map<string, number>();

  constructor(
    private readonly ports: AskedBackPorts,
    private readonly binary: string,
  ) {}

  /** The start of the clock: the memory, else the first reminder in the ledger. */
  #since(ask: PendingAsk, sends: readonly NudgeSend[]): number | undefined {
    return this.#reminded.get(keyOf(ask)) ?? remindersOf(sends, ask)[0];
  }

  /** A turn of `ferret` ended: it counts only once the ferret was handed the question. Whether anything was sent or given back. */
  async turnEnded(ferret: string): Promise<boolean> {
    const pending = await this.ports.pending(ferret);
    if (pending.length === 0) return false;
    const now = this.ports.now();
    const sends = await this.ports.sends(ferret);
    const fresh: PendingAsk[] = [];
    let moved = false;
    for (const ask of pending) {
      const since = this.#since(ask, sends);
      if (since === undefined) {
        // Handed over before this turn ended? The ledger says (a pointer's words are in it too).
        const handed = sends.some(
          send => carriesQuestion(send, ask.id) && Date.parse(send.acceptedAt) >= Date.parse(ask.askedAt) - 1_000,
        );
        if (!handed) continue;
        fresh.push(ask);
      } else if (now - since >= BACK_AFTER_REMINDER_MS) {
        moved = (await this.ports.giveBack(ask.id, ask.askedAt)) || moved;
      }
    }
    const due = fresh.filter(ask => remindersOf(sends, ask).length < MOST_REMINDERS);
    if (due.length > 0 && (await this.ports.mayRemind(ferret))) {
      // One line for each item, each with its own mark in the ledger: after a restart the ledger knows exactly which was reminded.
      for (const ask of due) {
        try {
          await this.ports.send(
            ferret,
            `${reminderIdOf(ask)}-${String(remindersOf(sends, ask).length + 1)}`,
            askedBackNudgeMessage([ask], this.binary),
          );
          this.#reminded.set(keyOf(ask), now);
          moved = true;
        } catch (error) {
          // A reminder that was refused (the ferret is stopped, or its line was not free) was never given: it starts no clock, and the item comes back after the hour from his question.
          this.ports.failed(ask.id, error);
        }
      }
    } else for (const ask of fresh) this.#reminded.set(keyOf(ask), now);
    return moved;
  }

  /**
   * Gives back what a ferret never answered within the hour (counted from its reminder, else from his question), a stopped ferret's too, saying so; forgets the
   * clocks of questions that no longer wait. Returns how many came back.
   */
  async sweep(): Promise<number> {
    const all = await this.ports.pending();
    const now = this.ports.now();
    const live = new Set(all.map(keyOf));
    for (const key of this.#reminded.keys()) if (!live.has(key)) this.#reminded.delete(key);
    const ledgers = new Map<string, readonly NudgeSend[]>();
    let back = 0;
    for (const ask of all) {
      try {
        const sends = ledgers.get(ask.ferret) ?? (await this.ports.sends(ask.ferret));
        ledgers.set(ask.ferret, sends);
        const since = this.#since(ask, sends) ?? Date.parse(ask.askedAt);
        if (now - since < NEVER_RUNS_MS) continue;
        const running = await this.ports.running(ask.ferret);
        if (await this.ports.giveBack(ask.id, ask.askedAt, running ? undefined : 'stopped')) back += 1;
      } catch (error) {
        this.ports.failed(ask.id, error);
      }
    }
    return back;
  }
}
