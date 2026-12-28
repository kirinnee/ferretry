/**
 * The proposal lifecycle: a reviewed change that exists only in memory until it is applied.
 *
 * The alternative — save the configuration, then apply a plan rebuilt from disk — cannot honour
 * "review before anything changes", because by the time the plan is rebuilt the host has already
 * been edited, and the plan applied is not the plan approved. So a proposal holds the whole change:
 * the revision it was derived from, the one change asked for, the candidate configuration the daemon
 * derived, and the exact preview that was shown. Applying
 * consumes that stored value and never re-reads a request body.
 *
 * ## THIS IS A TRANSACTION AND NOT AN AUTHORITY, AND IT USED TO BE BOTH
 *
 * It once carried a second system: a single-use eight-character code the host minted for one
 * proposal, a 120-second life, and a five-wrong-try budget per proposal. That was a parallel answer
 * to "who may turn a reviewed change into host state" — the question `docs/grants.md` already
 * answers, asked again in a vocabulary no other capability shared, and it is deleted. What is left
 * here decides nothing about a caller. It stages, it expires, it refuses a moved input and it hands
 * back exactly the artifact that was reviewed; every one of those is optimistic concurrency control,
 * and no capability toggle can express any of them.
 *
 * Everything a paired client controls is still bounded — how many proposals may exist and how long
 * they live — because a client that can make a daemon hold memory indefinitely has found a way to
 * take the daemon down without any credential at all. Those are resource bounds, not permissions.
 *
 * Pure apart from injected identity and time.
 */
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import { partlyAppliedSentence } from './apply-bracket.ts';

/** How many proposals one daemon will hold at once, across every client. */
const MAX_OPEN_PROPOSALS = 8;
/** How many applied changes are remembered, so a repeat apply is told it already happened. */
const MAX_CONSUMED_TOMBSTONES = 16;
/** How many times a repeated handle is tolerated before the identity source is called broken. */
const ID_MINT_ATTEMPTS = 4;
/** How long a reviewed change stays applicable. Long enough to read, short enough to be current. */
const PROPOSAL_TTL_SECONDS = 15 * 60;

type FleetProposalState = 'pending' | 'consumed';

/** One staged change. `Mutation` is the intent it was derived from; the store treats it as data. */
export interface FleetProposalRecord<Payload, Mutation> {
  readonly id: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  /** Digest of the raw configuration this change was derived from, or the absent sentinel. */
  readonly revision: string;
  readonly mutation: Mutation;
  /**
   * The exact artifact that produced the preview — the plan and the documents, built
   * once. Apply consumes this and never rebuilds: a rebuilt plan carries a new timestamp at
   * minimum, and may differ in any way the filesystem has changed since, so what landed would not
   * be what was reviewed.
   */
  readonly payload: Payload;
  /** One-line, server-derived description of what this change does, for the person reviewing it. */
  readonly summary: string;
  state: FleetProposalState;
  /** Set once an apply was cut short after these writes had landed: the change is spent, but only in part. */
  landed?: readonly string[];
  /** What a cut-short apply meant to write and did not (with {@link landed}). */
  notLanded?: readonly string[];
  /** True from the moment the change is spent until its apply ends: a read in between is told it is in progress. */
  applying?: boolean;
}

/** What a caller may see about a proposal. */
interface FleetProposalView<View, Mutation> {
  readonly id: string;
  readonly revision: string;
  readonly mutation: Mutation;
  readonly summary: string;
  readonly expiresAt: Instant;
  readonly state: FleetProposalState;
  readonly preview: View;
}

/**
 * Why a staged change cannot be used. EVERY MEMBER IS A FACT ABOUT THE CHANGE, never about the
 * caller — `unauthorized` used to sit here, and its removal is the whole point of this file's split.
 */
type FleetProposalProblem = 'unknown' | 'expired' | 'consumed' | 'exhausted' | 'applying';

export class FleetProposalRefusal extends Error {
  constructor(
    readonly problem: FleetProposalProblem,
    message: string,
    /** What a spent change tells beside its sentence: the lists of a partly applied one, or that it is in progress. */
    readonly extra?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'FleetProposalRefusal';
  }
}

export interface FleetProposalStoreOptions {
  readonly now: () => number;
  /** 22 URL-safe characters, supplied so identity is never derived from a clock. */
  readonly mintId: () => string;
}

/**
 * Bounded, expiring, single-use proposals for one daemon.
 *
 * Reads are non-destructive but never free: every accessor first retires whatever has expired, so a
 * client cannot keep a stale proposal alive by looking at it, and the bound on open proposals is a
 * bound on live ones rather than on ones ever created.
 */
export class FleetProposalStore<Payload, Mutation> {
  readonly #proposals = new Map<string, FleetProposalRecord<Payload, Mutation>>();
  constructor(private readonly options: FleetProposalStoreOptions) {}

  open(
    input: Omit<FleetProposalRecord<Payload, Mutation>, 'id' | 'createdAt' | 'expiresAt' | 'state' | 'approval'>,
  ): FleetProposalRecord<Payload, Mutation> {
    this.retireExpired();
    // Only proposals that could still be applied occupy a slot. A consumed one is kept so a repeat
    // apply can be told it already happened, but counting it would mean eight successful changes
    // locked the fleet out of any further change until they timed out — and the refusal would tell
    // a person to apply or abandon something they had already applied.
    if (this.openCount() >= MAX_OPEN_PROPOSALS) {
      throw new FleetProposalRefusal(
        'exhausted',
        `this daemon already holds ${MAX_OPEN_PROPOSALS} fleet changes awaiting review; apply one or let it expire before proposing another`,
      );
    }
    this.retireOldestConsumed();
    const createdAt = this.options.now();
    const record: FleetProposalRecord<Payload, Mutation> = {
      ...input,
      id: this.freeId(),
      createdAt,
      expiresAt: createdAt + PROPOSAL_TTL_SECONDS * 1000,
      state: 'pending',
    };
    this.#proposals.set(record.id, record);
    return record;
  }

  /** Lets go of the changes nobody spent that `replaced` names: a newer dry run of the same question stands for them. */
  drop(replaced: (mutation: Mutation) => boolean): void {
    for (const [id, record] of this.#proposals)
      if (record.state === 'pending' && replaced(record.mutation)) this.#proposals.delete(id);
  }

  /**
   * A handle nothing already holds.
   *
   * Storing under a repeated identifier would silently replace a change somebody else is reviewing
   * — so the apply they authorised would land a change they never read. A few retries cover the
   * accident; beyond that the identity source is broken and saying so is better than looping.
   */
  private freeId(): string {
    for (let attempt = 0; attempt < ID_MINT_ATTEMPTS; attempt += 1) {
      const id = `fy_fprop_${this.options.mintId()}`;
      if (!this.#proposals.has(id)) return id;
    }
    throw new FleetProposalRefusal(
      'exhausted',
      'could not mint an unused fleet proposal handle; the daemon will not replace a change already held',
    );
  }

  /** Whether this store holds a change under this id (pending or spent): an id it minted and has not forgotten. */
  knows(id: string): boolean {
    return this.#proposals.has(id);
  }

  /**
   * The live proposal with this id, or a refusal naming exactly why it cannot be used.
   *
   * Expiry is decided for *this* proposal before the sweep runs. Retiring first and then failing to
   * find it would report every timed-out change as one that never existed, and send a person
   * looking for a typo in an id that was correct.
   */
  require(id: string): FleetProposalRecord<Payload, Mutation> {
    const record = this.#proposals.get(id);
    // "Expired before it was applied" is only ever true of a change nobody spent: a spent one (whole, partly, or being
    // applied now) says what it is.
    if (record !== undefined && record.state === 'pending' && record.expiresAt <= this.options.now()) {
      this.#proposals.delete(id);
      throw new FleetProposalRefusal(
        'expired',
        `fleet proposal "${id}" expired before it was applied; review the change again`,
      );
    }
    this.retireExpired();
    if (record === undefined) {
      throw new FleetProposalRefusal('unknown', `no open fleet proposal with id "${id}" on this daemon`);
    }
    if (record.state === 'consumed') {
      if (record.applying === true)
        throw new FleetProposalRefusal(
          'applying',
          `fleet proposal "${id}" is being applied right now; read it again in a moment to see what landed`,
          { applying: true },
        );
      // A change cut short mid-way is spent but was NOT applied whole: say what landed, never "already applied".
      const landed = record.landed ?? [];
      throw new FleetProposalRefusal(
        'consumed',
        landed.length === 0
          ? `fleet proposal "${id}" has already been applied`
          : `fleet proposal "${id}" was only partly applied. ${partlyAppliedSentence(landed, record.notLanded)} Review the change again to finish it.`,
        landed.length === 0 ? undefined : { landed, notLanded: record.notLanded ?? [] },
      );
    }
    return record;
  }

  /**
   * Spend one staged change, synchronously.
   *
   * SYNCHRONOUS IS THE WHOLE OF "SINGLE USE". The state moves before the caller can await anything,
   * so two applies arriving together cannot both find it pending and both run. Whether the caller
   * was ALLOWED to spend it is decided before this is reached and is not this store's question —
   * that separation is what let the fleet's parallel approval system be deleted without touching
   * anything the transaction guarantees.
   */
  consume(id: string): FleetProposalRecord<Payload, Mutation> {
    const record = this.require(id);
    record.state = 'consumed';
    record.applying = true;
    this.retireOldestConsumed();
    return record;
  }

  /** Put a consumed proposal back, when the apply it authorised never reached the host. */
  restore(record: FleetProposalRecord<Payload, Mutation>): void {
    record.applying = false;
    if (this.#proposals.has(record.id)) record.state = 'pending';
  }

  /** The apply of a spent proposal has ended (whatever it did): a read is no longer told it is in progress. */
  settle(record: FleetProposalRecord<Payload, Mutation>): void {
    record.applying = false;
  }

  /** How many changes are still applicable. Consumed records are history, not capacity. */
  private openCount(): number {
    let open = 0;
    for (const record of this.#proposals.values()) {
      if (record.state === 'pending') open += 1;
    }
    return open;
  }

  /**
   * Keep the consumed tombstones bounded. They exist so a repeated apply is told "already applied"
   * rather than "never heard of it", which is worth a little memory and not an unbounded amount.
   */
  private retireOldestConsumed(): void {
    const consumed = [...this.#proposals.values()]
      .filter(record => record.state === 'consumed')
      .toSorted((left, right) => left.createdAt - right.createdAt);
    // Trimmed the moment one is added, not on the next unrelated call: waiting would let the bound
    // be exceeded for as long as nobody happens to propose anything.
    for (const record of consumed.slice(0, Math.max(0, consumed.length - MAX_CONSUMED_TOMBSTONES))) {
      this.#proposals.delete(record.id);
    }
  }

  private retireExpired(): void {
    const now = this.options.now();
    for (const [id, record] of this.#proposals) {
      // A change being applied, or left partly applied, is kept (bounded by the tombstone cap): a person asking what
      // landed must not be told it is unknown. (The receipt does not survive a daemon restart: deferred.)
      const speaking = record.state === 'consumed' && (record.applying === true || (record.landed?.length ?? 0) > 0);
      if (record.expiresAt <= now && !speaking) this.#proposals.delete(id);
    }
  }
}

/** The disclosable view of a proposal. */
export function redactProposal<Payload, View, Mutation>(
  record: FleetProposalRecord<Payload, Mutation>,
  viewOf: (payload: Payload) => View,
): FleetProposalView<View, Mutation> {
  return {
    id: record.id,
    revision: record.revision,
    mutation: record.mutation,
    summary: record.summary,
    expiresAt: instantFromEpochMs(record.expiresAt),
    state: record.state,
    preview: viewOf(record.payload),
  };
}
