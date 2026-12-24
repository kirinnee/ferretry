/**
 * THE INTENT (Work dispatch E6h-v2): the dispatcher's one durable decision per task, and the ONE pure function that turns it, with
 * fresh facts, into its next step.
 *
 * THE INVARIANT. Every dispatcher effect executes one durable per-task intent. The intent is committed in the planner's own
 * revision-guarded write (or, for a stop, in the deadline sweep's write that fails the task), against the work config the decision
 * read. {@link nextStep} drives it to a recorded outcome, and that one function covers retry, undo and give-up. No ferret the
 * scheduler launched stays live unless an intent or an assignee names it (the reconciler's orphan sweep is the backstop).
 *
 * WHAT EACH KIND IS.
 * - `start`: launch a helper under the intent's key (the same key twice is one ferret), then assign it and close the intent in ONE guarded write.
 * - `continue`: hand a ready step to its unit's idle agent through the Mailbox under the intent's key, and assign it and close the intent once the send is delivered.
 * - `lead`: hand a parent task to its topic's lead (resuming a stopped lead first), then assign it and close the intent in one write.
 * - `stop`: what a failed task still holds: stop its helper, tell its lead, order its rounds stopped. It closes only when nothing is left to do.
 *
 * WHY ONE FUNCTION. "Do" and "undo" are not different code paths with different gates: whether the task still wants the intent, whether
 * the work config moved since the decision, whether the switch is on and what the ferret, the Mailbox and the taker say NOW are all
 * facts, and each (kind × fact) cell has exactly one answer. Undo is an ordinary step, so it is never gated away, and it is the only
 * step that may run while the switch is off.
 *
 * Pure and total: no clock, no store, no port. The reconciler reads the facts and executes the one step; it holds no rule of its own.
 */
import { createHash } from 'node:crypto';
import type { Task, WorkConfig, WorkIntent, WorkRefusalCode } from '../../../contract/index.ts';

/** The namespace of the request ids the SCHEDULER starts helpers under (the Ferrets reservation of the board plugin). Nothing else in Board spells it. */
export const START_KEY_PREFIX = 'work:';

/** The most paced attempts (a launch, a resume, a stop, an order) before an intent gives up. A send's attempts are the Mailbox's, never counted here. */
export const MAX_ATTEMPTS = 5;

/** The wait before the next paced attempt after the `attempt`th failed one: 30 s, doubling, never more than 10 minutes. */
export const backoffMs = (attempt: number): number => Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 600_000);

/** The key of the start `id` of `task`: the request id Ferrets reserves the helper under. */
export const startKeyOf = (task: string, id: number): string => `${START_KEY_PREFIX}${task}:${String(id)}`;
/** The key of the hand-over `id` of `task`: the Mailbox send id. */
const nextKeyOf = (task: string, id: number): string => `work-next:${task}:${String(id)}`;
/** The key of the lead hand-over `id` of `task`. */
const leadKeyOf = (task: string, id: number): string => `work-lead:${task}:${String(id)}`;
/** The key of the stop `id` of `task`. */
const stopKeyOf = (task: string, id: number): string => `work-stop:${task}:${String(id)}`;

/** The key an intent of `kind` and `id` on `task` carries. */
export const keyOf = (kind: Exclude<WorkIntent['kind'], 'rounds'>, task: string, id: number): string => {
  switch (kind) {
    case 'start':
      return startKeyOf(task, id);
    case 'continue':
      return nextKeyOf(task, id);
    case 'lead':
      return leadKeyOf(task, id);
    case 'stop':
      return stopKeyOf(task, id);
  }
};

/** Stable JSON: object keys sorted, so two readings of one config digest alike. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, each]) => each !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, each]) => `${JSON.stringify(key)}:${canonical(each)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

/**
 * The digest of the work config a decision reads: the switch, the caps, the spend limits, everything the plan stands on. How many tasks have
 * rounds at once is left out: it voids no decision that was made, and a digest it changed would undo the helper starts an update finds open.
 */
export const configDigestOf = ({ roundsAtOnce: _bound, ...work }: WorkConfig): string =>
  createHash('sha256').update(canonical(work)).digest('hex').slice(0, 16);

/** The next intent a task gets after `previous` (the one it holds now, if any): the next id, never a reuse. */
export const nextIntentId = (previous: WorkIntent | undefined): number =>
  previous === undefined ? 1 : previous.id + 1;

/**
 * Whether a person (or a ferret, or the daemon acting for one) did something to the task after the history event `after`: a refusal's wait ends
 * when somebody entitled moves the task again. The scheduler's own writes (a plain daemon act) never count.
 */
export const personMovedSince = (task: Pick<Task, 'history'>, after: number): boolean =>
  task.history.some(event => event.seq > after && (event.actor.kind !== 'daemon' || event.actor.ferret !== undefined));

/** Whether an intent is still open (no outcome). */
export const isOpen = (intent: WorkIntent | undefined): intent is WorkIntent =>
  intent !== undefined && intent.outcome === undefined;

// ── the facts ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the Mailbox's send ledger says of the intent's key. `unknown` (Conversation off, the ledger unreadable) is a WAIT, never `none`. */
export type Delivery =
  | { readonly fate: 'unknown' }
  | { readonly fate: 'none' }
  | { readonly fate: 'pending' }
  | { readonly fate: 'delivered' }
  /** A failed send; `retryAt` is the instant (ms) the ledger's own backoff allows the next retry. */
  | { readonly fate: 'failed'; readonly retryAt: number }
  /** The ledger's own attempts ran out. */
  | { readonly fate: 'exhausted' };

/**
 * What Ferrets says of the ferret the start key names. `gone`: it ran and was stopped. `failed`: its launch never ran (a start under the same key
 * answers that again). `unknown`: the reservations could not be read.
 */
export type KeyedFerret = 'none' | 'reserved' | 'live' | 'gone' | 'failed' | 'unknown';

/** A preflight refusal: a fact the start needs and the board cannot find (and the code that names it). */
export interface Blocker {
  readonly code: WorkRefusalCode;
  readonly why: string;
}

/** What every kind reads. */
interface Common {
  /** The instant now, in epoch milliseconds. */
  readonly now: number;
  /** Whether dispatch is switched on RIGHT NOW. */
  readonly switchOn: boolean;
  /** The digest of the work config RIGHT NOW. */
  readonly config: string;
  /** Whether the task, as it is now, still wants this intent (see the reconciler's `wantsOf`). */
  readonly wanted: boolean;
}

export type Facts =
  | (Common & {
      readonly kind: 'start';
      readonly ferret: KeyedFerret;
      readonly blocker?: Blocker | undefined;
      /** The ferret the key names already holds the task (it took it itself before the commit landed): a completed claim, never undone. */
      readonly taken?: boolean;
    })
  | (Common & {
      readonly kind: 'continue';
      readonly carrier: boolean;
      readonly delivery: Delivery;
      /** A fact the hand-over needs (the shared start authority) and the task lacks: it is refused before anything is sent. */
      readonly blocker?: Blocker | undefined;
    })
  | (Common & {
      readonly kind: 'lead';
      readonly lead: 'live' | 'down' | 'none';
      /** As for a continue: the lead is not resumed for a task nobody may start work on. */
      readonly blocker?: Blocker | undefined;
    })
  | (Common & {
      readonly kind: 'stop';
      /** Who holds the failed task now: a live helper (stopped), a live lead or anything unclassifiable (told, never stopped), or nobody live. */
      readonly holder: 'helper' | 'other' | 'none';
      /** Whether its rounds or timer still owe a stop order (an ordered kind no taker has taken yet). */
      readonly order: 'owed' | 'clear';
    });

/** The ONE step an intent takes now. */
export type Step =
  /** Nothing to do now: not due, a fact unknown, the switch off, a send pending. */
  | { readonly step: 'wait'; readonly why: string }
  /** `startHelper(key)`: idempotent by key, so a replay after a crash is the same ferret. */
  | { readonly step: 'launch' }
  /** Assign the task and close the intent `done`, in one guarded write. */
  | { readonly step: 'commit' }
  /** The first Mailbox send under the key. */
  | { readonly step: 'send' }
  /** The Mailbox's own retry of a failed send. */
  | { readonly step: 'retry' }
  /** Resume the stopped lead with the hand-over. */
  | { readonly step: 'resume' }
  /** Stop the failed task's live helper. */
  | { readonly step: 'stopFerret' }
  /** Ask the takers of the task's rounds or timer to stop. */
  | { readonly step: 'order' }
  /** Tell the failed task's lead (never stopped), then close. */
  | { readonly step: 'notify' }
  /** Stop the ferret the key names, then close `cancelled` once it is no longer live. */
  | { readonly step: 'undo' }
  /** Close `cancelled`: nothing live is left to undo. */
  | { readonly step: 'cancel'; readonly why: string }
  /** Close `refused` with the fact it waits on. */
  | { readonly step: 'refuse'; readonly code: WorkRefusalCode; readonly why: string }
  /** Close `gave-up`. */
  | { readonly step: 'giveUp'; readonly why: string }
  /** Close `done`: a stop with nothing left. */
  | { readonly step: 'close' };

/** The reconciler's view of the hand-over: what the ledger says, one send, one retry. */
export interface HandOver {
  /** What the Mailbox's ledger says of the hand-over `key` to `ferret`. */
  record(ferret: string, key: string): Promise<Delivery>;
  /** Sends `message` as the one durable send `key` (the same key twice is one message). Answers the ledger's fact afterwards. */
  send(ferret: string, message: string, key: string): Promise<Delivery>;
  /** Asks the Mailbox to retry the failed send `key` once more. Answers the ledger's fact afterwards. */
  retrySend(ferret: string, key: string): Promise<Delivery>;
}

const holdOn = (why: string): Step => ({ step: 'wait', why });

/** Whether a paced attempt may be made now. */
const due = (intent: WorkIntent, now: number): boolean =>
  intent.nextAt === undefined || now >= Date.parse(intent.nextAt);

const EXHAUSTED = 'it was tried too many times';

/** A step the reconciler paces: made when due, given up when the tries ran out. */
const paced = (intent: WorkIntent, now: number, step: Step, exhausted: Step): Step =>
  intent.attempt >= MAX_ATTEMPTS ? exhausted : due(intent, now) ? step : holdOn('backing off before the next try');

const startStep = (intent: WorkIntent, facts: Facts & { readonly kind: 'start' }): Step => {
  if (facts.taken === true && facts.ferret === 'live')
    return facts.switchOn ? { step: 'commit' } : holdOn('dispatch is off');
  const moved = facts.config !== intent.config;
  if (!facts.wanted || moved) {
    const why = facts.wanted ? 'the work config changed since the decision' : 'the task no longer wants it';
    // Undo: the ferret the key names is stopped, and the intent closes only once it is gone. Only a read that cannot tell waits.
    if (facts.ferret === 'live') return { step: 'undo' };
    if (facts.ferret === 'unknown') return holdOn('what the start key named could not be read');
    return { step: 'cancel', why };
  }
  if (!facts.switchOn) return holdOn('dispatch is off');
  switch (facts.ferret) {
    case 'unknown':
      return holdOn('what the start key named could not be read');
    case 'live':
    case 'gone':
      return { step: 'commit' };
    case 'failed':
      // Its launch never ran: nothing was assigned and no replacement is spent. The key is dead, so the task waits on the refusal.
      return { step: 'refuse', code: 'start-refused', why: 'the ferret was reserved but its launch never ran' };
    case 'none':
    case 'reserved':
      if (facts.blocker !== undefined) return { step: 'refuse', code: facts.blocker.code, why: facts.blocker.why };
      return paced(
        intent,
        facts.now,
        { step: 'launch' },
        { step: 'refuse', code: 'start-refused', why: `no ferret was started: ${EXHAUSTED}` },
      );
  }
};

const continueStep = (intent: WorkIntent, facts: Facts & { readonly kind: 'continue' }): Step => {
  const { delivery } = facts;
  // A hand-over the agent HAS is never withdrawn by a later edit of the work config: it is committed while the task still wants it.
  const kept = delivery.fate === 'delivered' && facts.wanted;
  if (!kept && (!facts.wanted || facts.config !== intent.config)) {
    // A message queued with the Mailbox (or one the ledger cannot be read for) may still be delivered: only once it has settled is the intent
    // replaced, so the same hand-over is never queued twice under two keys.
    if (delivery.fate === 'pending' || delivery.fate === 'unknown')
      return holdOn('a queued hand-over has to settle first');
    return {
      step: 'cancel',
      why: facts.wanted ? 'the work config changed since the decision' : 'the task no longer wants it',
    };
  }
  if (!facts.switchOn) return holdOn('dispatch is off');
  switch (delivery.fate) {
    case 'delivered':
      return { step: 'commit' };
    case 'unknown':
      return holdOn('the Mailbox ledger could not be read');
    case 'pending':
      return holdOn('the hand-over is queued with the Mailbox');
    case 'exhausted':
      return { step: 'giveUp', why: 'the hand-over could not be delivered after the Mailbox’s retries' };
    case 'failed':
      if (!facts.carrier) return { step: 'giveUp', why: 'its unit’s agent can no longer take the step' };
      return facts.now >= delivery.retryAt ? { step: 'retry' } : holdOn('the Mailbox backs off before its next retry');
    case 'none':
      if (facts.blocker !== undefined) return { step: 'refuse', code: facts.blocker.code, why: facts.blocker.why };
      if (!facts.carrier) return { step: 'giveUp', why: 'its unit’s agent can no longer take the step' };
      return paced(
        intent,
        facts.now,
        { step: 'send' },
        { step: 'giveUp', why: `the hand-over could not be sent: ${EXHAUSTED}` },
      );
  }
};

const leadStep = (intent: WorkIntent, facts: Facts & { readonly kind: 'lead' }): Step => {
  if (!facts.wanted || facts.config !== intent.config)
    return {
      step: 'cancel',
      why: facts.wanted ? 'the work config changed since the decision' : 'the task no longer wants it',
    };
  if (!facts.switchOn) return holdOn('dispatch is off');
  switch (facts.lead) {
    case 'none':
      return { step: 'refuse', code: 'no-lead', why: 'it has no topic lead to hold it: nothing starts on it' };
    case 'live':
      return { step: 'commit' };
    case 'down':
      if (facts.blocker !== undefined) return { step: 'refuse', code: facts.blocker.code, why: facts.blocker.why };
      return paced(
        intent,
        facts.now,
        { step: 'resume' },
        { step: 'giveUp', why: `its lead could not be resumed: ${EXHAUSTED}` },
      );
  }
};

const stopStep = (intent: WorkIntent, facts: Facts & { readonly kind: 'stop' }): Step => {
  // A stop is the undo of work a failed task still holds: the work config does not matter to it, the switch does.
  if (!facts.wanted) return { step: 'cancel', why: 'the task is no longer failed' };
  if (!facts.switchOn) return holdOn('dispatch is off');
  switch (facts.holder) {
    case 'helper':
      return paced(
        intent,
        facts.now,
        { step: 'stopFerret' },
        { step: 'giveUp', why: `its helper could not be stopped: ${EXHAUSTED}` },
      );
    case 'other':
      // A lead (or anything unclassifiable) is never stopped, but the rounds or timer of its failed make or watch task still are: the order comes
      // first (paced, as for nobody), and the lead is told once it is clear.
      return facts.order === 'clear'
        ? { step: 'notify' }
        : paced(
            intent,
            facts.now,
            { step: 'order' },
            { step: 'giveUp', why: `no taker took the stop of its work: ${EXHAUSTED}` },
          );
    case 'none':
      return facts.order === 'clear'
        ? { step: 'close' }
        : paced(
            intent,
            facts.now,
            { step: 'order' },
            { step: 'giveUp', why: `no taker took the stop of its work: ${EXHAUSTED}` },
          );
  }
};

/**
 * The ONE step an intent takes, from fresh facts. Pure and total: every (kind × fact) cell has exactly one answer, and a closed
 * intent, or facts of another kind, only wait.
 */
export const nextStep = (intent: WorkIntent, facts: Facts): Step => {
  if (intent.outcome !== undefined) return holdOn('the intent is closed');
  if (facts.kind !== intent.kind) return holdOn('the facts are of another kind of intent');
  switch (facts.kind) {
    case 'start':
      return startStep(intent, facts);
    case 'continue':
      return continueStep(intent, facts);
    case 'lead':
      return leadStep(intent, facts);
    case 'stop':
      return stopStep(intent, facts);
  }
};
