import { AskIdSchema, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import {
  PAIR_ASK_KEY_PREFIX,
  PAIR_ASK_LIFE_MS,
  PAIR_ASK_MAX_OPEN,
  PAIR_ASK_NO_HOLD_MS,
  type PairAskAnswer,
  type PairAskInput,
  type PairAskPhase,
  type PairAskRights,
  type PairAskView,
} from '../../../contract/pair-ask.ts';

/**
 * A FERRET ASKS FOR A DEVICE TO BE PAIRED (docs/pairing.md, "A ferret asks for a pairing").
 *
 * - THIS HOLDS NO CODE AND MAKES NONE. It keeps who asked, the name and reason the ferret wrote, and how the ask stands. The code is made
 *   by the person's own device on `POST /v1/pair/code`, which names the ask; this class only answers whether that ask is still open
 *   ({@link PairAsks.take}) and then ends its request. A ferret is told only that a code WAS made, never that a device is paired.
 * - ONE YES, ONE CODE: {@link PairAsks.take} is synchronous and spends the ask, so two devices pressing at once make one code between
 *   them. A code made after that is a new press of the person's own, not this ask's.
 * - AN ASK THAT NOBODY ANSWERS LEAVES AFTER {@link PAIR_ASK_LIFE_MS}, ITS FERRET TOLD ON ITS NEXT CALL (a ferret that ended meanwhile is told nothing).
 * - ONE ASK PER FERRET, {@link PAIR_ASK_MAX_OPEN} ON THE MACHINE. After a no this ferret asks for no pairing at all for a day, whatever
 *   name it gives. A restart forgets the day (declared: the file stores nothing about asks), and the Requests it left are ended at start.
 * - THE FERRET'S WORDS ARE NEVER IN THE ITEM: the item is drawn with links and marks, the request card draws the name and reason as plain
 *   text marked as the ferret's own.
 */

type AsksPort = Pick<AsksApiV2, 'raiseRequest' | 'close' | 'find'>;

interface PairAskRow {
  readonly id: string;
  readonly ferret: string;
  readonly name: string;
  readonly rights: PairAskRights;
  readonly why: string;
  readonly raisedMs: number;
  /** The Request's id, once it is raised. */
  item?: string;
}

export interface PairAskDeps {
  /** Asks' view for this plugin; `undefined` while it cannot be reached. */
  readonly asks: () => AsksPort | undefined;
  readonly nowMs: () => number;
  /** A fresh short id. */
  readonly ids: () => string;
  readonly warn: (message: string) => void;
}

const SENTENCES: Readonly<Record<PairAskPhase, string>> = {
  open: 'Waiting on the owner: the request is open on their screen. Nothing is made until they allow it there and then use their passkey. Go on with other work, and do not ask again.',
  made: 'The owner made a code on their own screen. You are not told it: it is for their eyes alone. That does not mean a device is paired. Do not ask again.',
  declined: 'The owner said no. Do not ask for a pairing again on your own; tell your lead if it matters.',
  expired: 'The owner did not answer in time and nothing was made. Ask them in words, not by asking again.',
  left: 'The ask is gone.',
};

const NOT_NOW = 'You cannot ask for a pairing now: the owner said no a short while ago. Ask them in words.';
const TOO_MANY = 'Too many pairing asks wait for the owner already. Go on without it, or tell your lead.';
const NO_ASKS = 'The owner cannot be asked from here now. Tell them in words that you need a device added.';

/** An ask spent by the mint: who asked, and its request. */
export interface TakenAsk {
  readonly ferret: string;
  readonly name: string;
  readonly item: string | undefined;
}

const pairAskAnswer = (phase: PairAskPhase, sentence: string = SENTENCES[phase]): PairAskAnswer => ({
  phase,
  sentence,
});

export class PairAsks {
  readonly #open = new Map<string, PairAskRow>();
  /** How an ask of a ferret ended, and for which name, handed to its next call for that name once. */
  readonly #ended = new Map<string, { readonly phase: PairAskPhase; readonly name: string }>();
  /** Until when a ferret asks for no pairing at all. */
  readonly #noUntil = new Map<string, number>();

  constructor(private readonly deps: PairAskDeps) {}

  /** A ferret's `pair_ask`. Total: every refusal is a sentence. */
  async ask(ferret: string, input: PairAskInput): Promise<PairAskAnswer> {
    await this.#tidy();
    const told = this.#ended.get(ferret);
    if (told !== undefined) {
      this.#ended.delete(ferret);
      // The end of an ask is told to the ask of the same name; another name is a new wish and raises its own request.
      if (told.name === input.name || told.phase === 'declined') return pairAskAnswer(told.phase);
    }
    if (this.#rowOf(ferret) !== undefined) return pairAskAnswer('open');
    if ((this.#noUntil.get(ferret) ?? 0) > this.deps.nowMs()) return pairAskAnswer('declined', NOT_NOW);
    if (this.#open.size >= PAIR_ASK_MAX_OPEN) return pairAskAnswer('left', TOO_MANY);
    const asks = this.deps.asks();
    if (asks?.raiseRequest === undefined) return pairAskAnswer('left', NO_ASKS);
    const row: PairAskRow = {
      id: this.deps.ids(),
      ferret,
      name: input.name,
      rights: input.rights,
      why: input.why,
      raisedMs: this.deps.nowMs(),
    };
    this.#open.set(row.id, row);
    try {
      const raised = await asks.raiseRequest(requestOf(row, row.raisedMs + PAIR_ASK_LIFE_MS), {
        requestId: `access.pair-ask.raise:${row.id}`,
      });
      row.item = raised.id;
    } catch {
      this.#open.delete(row.id);
      this.deps.warn('a ferret\u2019s ask for a pairing could not be raised as a request');
      return pairAskAnswer('left', NO_ASKS);
    }
    return pairAskAnswer('open');
  }

  /** What the person's device draws: every open ask, no code and no link. */
  async list(): Promise<readonly PairAskView[]> {
    await this.#tidy();
    return [...this.#open.values()].map(row => ({
      id: row.id,
      ferret: row.ferret,
      name: row.name,
      askedRights: row.rights,
      why: row.why,
      raisedAt: new Date(row.raisedMs).toISOString() as PairAskView['raisedAt'],
      ...(row.item === undefined ? {} : { ask: row.item }),
    }));
  }

  /** Whether an ask is still open: the mint asks before it makes anything. */
  async isOpen(id: string): Promise<boolean> {
    await this.#tidy();
    return this.#open.has(id);
  }

  /**
   * SPENDS THE ASK, synchronously: `true` for exactly one caller, and only while it is open. Called right before the code is made, so a
   * second device at the same moment is refused.
   */
  take(id: string): TakenAsk | undefined {
    const row = this.#open.get(id);
    if (row === undefined || this.deps.nowMs() >= row.raisedMs + PAIR_ASK_LIFE_MS) return undefined;
    this.#open.delete(id);
    return { ferret: row.ferret, name: row.name, item: row.item };
  }

  /** After a code was made for a taken ask: its request ends as allowed, on every device, and the ferret is told once. */
  async made(taken: TakenAsk): Promise<void> {
    this.#ended.set(taken.ferret, { phase: 'made', name: taken.name });
    await this.#end(taken.item, 'approved');
  }

  /** The code could not be made for a taken ask: nothing was made, and the request ends so nobody waits on it. */
  async aborted(taken: TakenAsk): Promise<void> {
    this.#ended.set(taken.ferret, { phase: 'left', name: taken.name });
    await this.#end(taken.item, 'withdrawn');
  }

  /** The person's no. `false`: no such open ask. */
  async decline(id: string): Promise<boolean> {
    const row = this.#open.get(id);
    if (row === undefined) return false;
    this.#open.delete(id);
    this.#ended.set(row.ferret, { phase: 'declined', name: row.name });
    this.#noUntil.set(row.ferret, this.deps.nowMs() + PAIR_ASK_NO_HOLD_MS);
    await this.#end(row.item, 'refused');
    return true;
  }

  /** At start: a request an earlier run left open can no longer be answered, so it ends. */
  async sweep(): Promise<void> {
    const asks = this.deps.asks();
    if (asks === undefined) return;
    try {
      const found = await asks.find({ keyPrefix: PAIR_ASK_KEY_PREFIX, state: ['open'], limit: 50 });
      for (const stale of found.rows)
        await asks.close(
          AskIdSchema.parse(stale.id),
          { reason: 'source-gone' },
          { requestId: `access.pair-ask.sweep:${stale.id}` },
        );
    } catch {
      this.deps.warn('requests for a pairing an earlier run left could not be ended');
    }
  }

  #rowOf(ferret: string): PairAskRow | undefined {
    return [...this.#open.values()].find(row => row.ferret === ferret);
  }

  /** Asks that waited past their life leave, and their ferret is told when it next calls. */
  async #tidy(): Promise<void> {
    const now = this.deps.nowMs();
    for (const row of [...this.#open.values()]) {
      if (now < row.raisedMs + PAIR_ASK_LIFE_MS) continue;
      this.#open.delete(row.id);
      this.#ended.set(row.ferret, { phase: 'expired', name: row.name });
      await this.#end(row.item, 'expired');
    }
  }

  async #end(item: string | undefined, reason: 'approved' | 'refused' | 'expired' | 'withdrawn'): Promise<void> {
    if (item === undefined) return;
    try {
      await this.deps
        .asks()
        ?.close(AskIdSchema.parse(item), { reason }, { requestId: `access.pair-ask.end:${item}:${reason}` });
    } catch {
      this.deps.warn('the request of a pairing ask could not be ended');
    }
  }
}

/** The Request the person answers. Nothing the ferret wrote is in it. */
function requestOf(row: PairAskRow, expiresMs: number) {
  const key = `${PAIR_ASK_KEY_PREFIX}${row.id}`;
  return {
    title: 'Add a device?',
    premise: 'A ferret asks for a device to be added.\nNothing is made until you allow it here.',
    context:
      'The request shows the name the ferret gave, what it asks the device may do and why. Allow opens your own Add a device screen, where you use your passkey; the code is made there and never goes to the ferret. Answering this item anywhere else changes nothing.',
    urgency: 2,
    round: {
      action: {
        type: 'choice' as const,
        options: [
          { id: 'allow', label: 'Allow', detail: 'Open Add a device on your screen.' },
          { id: 'refuse', label: 'No', detail: 'Nothing is made.' },
        ],
        recommended: 'refuse',
        why: 'Allow it only if you want this device added.',
      },
      after: 'Only the request itself opens the screen: this answer changes nothing.',
    },
    request: {
      place: 'request' as const,
      cause: 'other' as const,
      expiresAt: new Date(expiresMs).toISOString(),
      default: 'deny',
      problemKey: key,
      yes: ['allow'],
      unlocks: 'Opens Add a device.',
    },
    raiseKey: key,
    waiting: row.ferret,
  };
}
