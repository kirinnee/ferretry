import { ASK_STATES, NOTICE_BUZZ_URGENCY } from '@ferretry/core-asks/contract/v2';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { findAll } from '../../../daemon/ask-reads.ts';
import type {
  WardenAgendaWrite,
  WardenAutoMovePorts,
  WardenEscalationRaise,
  WardenRevivePorts,
} from '../../../daemon/lib/index.ts';
import type { MachineAgendaPort, MachineRaise } from '../../../daemon/lib/machine-notices.ts';
import type { MoveProposal } from '../../../daemon/lib/move-proposal.ts';
import { reviveNoticeWords } from '../../../daemon/lib/revive-notice.ts';

/**
 * The owner-path checker ("sink checker") of the proof suite (docs: site-warden `proof.mdx`, "Who heard").
 *
 * Every scenario ends the same way: who heard? For the owner the only allowed answers are NOTHING, or exactly ONE
 * request. The checker collects every path a Warden act can reach the owner by, so a scenario asserts the answer once
 * instead of listing the ports it remembers:
 *
 *  - `raise`: a card or notice written on a ferret's agenda board: the sweep's `attention.raise`, and the plain notices of
 *    the move and revive services (`asks.ts` `notice()`, key `f.<ferret>.<ref>`, the same family);
 *  - `list`: the machine's standing items ("these ferrets are stuck…", the orphan list, the failed-move list), through
 *    `MachineAgendaPort` or the sweep's orphan port;
 *  - `proposal`: a move the owner is asked to approve (`WardenAutoMovePorts.propose`);
 *  - `ask`: an ask standing open in Asks, read back from the store after the act.
 *
 * and, for each, whether it BUZZES the phone (`push`): a request that says `ping`, or an ask at or above
 * `NOTICE_BUZZ_URGENCY`. A path that cannot tell is `unknown`, which no "quiet" assertion accepts.
 *
 * It wraps the ports the sweep harness already fakes (`sweep-harness.ts`); it is not a second harness. The HARNESS owns
 * the sink (`harness().sink`): its `attention.raise` and `orphans.sync` fakes record into it, so a scenario cannot
 * forget to read it. The harness also builds the revive and auto-move services itself, over {@link OwnerSink.revivePorts}
 * and {@link OwnerSink.autoMovePorts} (it takes the BASE ports), and wraps `stuckInput.add` / `stuckInbox.add`, so a
 * scenario cannot hand it a silent owner-facing port. A ready-built service or a second sink is an error the assertion
 * names (see {@link expectOwnerHeard}).
 *
 * A sink nothing was ever read into cannot say "nothing": `none()` on one FAILS (see {@link OwnerSink.reads}), because
 * silence from a checker that was not wired in proves nothing.
 */

type OwnerPath = 'raise' | 'list' | 'proposal' | 'ask';

/** Whether it buzzes the phone. `unknown`: the port that carried it says nothing about it. */
type Buzz = 'buzz' | 'quiet' | 'unknown';

/** One thing the owner can now see. */
export interface Heard {
  readonly path: OwnerPath;
  /** Its identity: the same key again is the same request, re-worded or repeated, never a second one. */
  readonly key: string;
  /** What kind of request it is: an anomaly kind, a notice ref, a proposal's trigger. */
  readonly kind: string;
  readonly buzz: Buzz;
  readonly text: string;
}

/** What a scenario asserts about who heard. */
export type OwnerExpectation =
  | { readonly expect: 'none' }
  | { readonly expect: 'one-request'; readonly kind: string }
  | { readonly expect: 'quiet-list' };

/** The test's own ports, minus the ones that reach the owner: the sink supplies those. */
export type AutoMoveBasePorts = Omit<WardenAutoMovePorts, 'propose' | 'notifyOwner' | 'failed'>;
export type ReviveBasePorts = Omit<WardenRevivePorts, 'notifyOwner'>;

/** The owner heard nothing at all. */
export const none = (): OwnerExpectation => ({ expect: 'none' });
/** The owner heard exactly one request, of this kind (the same request repeated or re-worded is still one). */
export const exactlyOneRequest = (kind: string): OwnerExpectation => ({ expect: 'one-request', kind });
/** The owner heard only standing list notices, and none of them buzzed: Activity and the lists, no push. */
export const quietListOnly = (): OwnerExpectation => ({ expect: 'quiet-list' });

const describeAll = (heard: readonly Heard[]): string =>
  heard.length === 0
    ? 'nothing'
    : heard.map(entry => `${entry.path}:${entry.kind} [${entry.key}] ${entry.buzz} “${entry.text}”`).join('; ');

export class OwnerSink {
  private readonly seen = new Map<string, Heard>();
  private consulted = 0;
  private readonly bypassed: string[] = [];
  private sweeping = 0;

  constructor() {
    inFlight?.sinks.add(this);
  }

  /**
   * A ready-built owner-facing service was handed to the harness past this sink (the non-proof escape hatch of
   * `sweep-harness.ts`): what it told the owner is not recorded here, so nothing may be asserted on this sink.
   */
  handedPast(what: string): void {
    this.bypassed.push(what);
  }

  /**
   * How many times a sweep ran under the sink, a port it wraps was called, or an Asks board was read into it, whether or
   * not it carried anything to the owner. Zero means the sink was never wired in, so "the owner heard nothing" is not a finding.
   */
  get reads(): number {
    return this.consulted;
  }

  /**
   * A sweep began under this sink (the harness reports it): the sink was wired in, even if the sweep told the owner
   * nothing. Until {@link OwnerSink.sweepEnded}, no assertion may be made: the sweep can still reach the owner.
   */
  sweepStarted(): void {
    this.sweeping += 1;
    this.touch();
  }

  /** The sweep that began under this sink has finished (or thrown): its last word to the owner has been said. */
  sweepEnded(): void {
    this.sweeping -= 1;
  }

  /** Counts one call of a wrapped port. */
  private touch(): void {
    this.consulted += 1;
  }

  /** Everything the owner can see, once per key, in the order it first arrived. */
  get heard(): readonly Heard[] {
    return [...this.seen.values()];
  }

  /** What buzzed the phone. */
  get pushes(): readonly Heard[] {
    return this.heard.filter(entry => entry.buzz === 'buzz');
  }

  /** Records what the owner can now see. The same path and key again replaces the entry: a re-word, not a second request. */
  record(entry: Heard): void {
    const id = JSON.stringify([entry.path, entry.key]);
    this.seen.set(id, entry);
  }

  /**
   * A machine agenda that reports to the sink: hand it to the real notice lists (`StuckInputList`, `StuckInboxList`,
   * the Asks adapter's) so the `ping` they set is the real one. Closing a notice withdraws nothing already heard: the
   * owner's phone has buzzed.
   */
  machineAgenda(): MachineAgendaPort {
    return {
      raiseOrUpdate: async (ref: string, request: MachineRaise) => {
        this.touch();
        this.record({
          path: 'list',
          key: ref,
          kind: ref,
          buzz: request.ping === true ? 'buzz' : 'quiet',
          text: request.subject,
        });
      },
      resolve: async () => this.touch(),
    };
  }

  /**
   * The sweep's `autoMove.propose` port: a proposal is a request to the owner, and it BUZZES: Asks raises it at
   * `NOTICE_BUZZ_URGENCY` (`asks.ts` `proposeMove`, urgency 2).
   */
  proposeMove = async (proposal: MoveProposal): Promise<'raised'> => {
    this.touch();
    this.record({
      path: 'proposal',
      key: `${proposal.sessionId}|${proposal.from}|${proposal.to}|${proposal.episode}`,
      kind: `move:${proposal.trigger}`,
      buzz: 'buzz',
      text: `${proposal.sessionId}: ${proposal.from} to ${proposal.to}`,
    });
    return 'raised';
  };

  /**
   * The auto-move service's owner-facing ports, all three: `propose` (a buzzing approval), `notifyOwner` (the ferret goes on the one machine notice
   * of ferrets that wait or could not move) and `failed` (the one machine item of ferrets that could not be moved: it
   * buzzes unless `quiet`). The test hands everything else; it cannot hand a silent one of these.
   */
  autoMovePorts(ports: AutoMoveBasePorts): WardenAutoMovePorts {
    return {
      ...ports,
      propose: async proposal => await this.proposeMove(proposal),
      notifyOwner: async notice => {
        this.touch();
        // The ferret goes on the ONE machine notice; it buzzes only when a move failed (a ferret that waits for a login is told quietly).
        this.record({
          path: 'list',
          key: 'warden:auto-move-failed',
          kind: 'warden:auto-move-failed',
          buzz: notice.facts.kind === 'waiting' ? 'quiet' : 'buzz',
          text: `${notice.sessionId}: ${notice.subject}`,
        });
      },
      failed: async (sessionId, detail, quiet) => {
        this.touch();
        this.record({
          path: 'list',
          key: 'warden:auto-move-failed',
          kind: 'warden:auto-move-failed',
          buzz: quiet ? 'quiet' : 'buzz',
          text: `${sessionId}: ${detail}`,
        });
      },
    };
  }

  /** The auto-revive service's owner-facing port: a plain notice on the ferret's board (a `raise`), quiet. */
  revivePorts(ports: ReviveBasePorts): WardenRevivePorts {
    return {
      ...ports,
      notifyOwner: async notice => {
        this.touch();
        const kind = notice.kind === 'cap' ? 'warden-revive-cap' : 'warden-revive-breaker';
        const words = reviveNoticeWords(notice, undefined);
        this.record({
          path: 'raise',
          key: `${kind}|${notice.sessionId}`,
          kind,
          buzz: 'quiet',
          text: `${words.subject}: ${words.why}`,
        });
      },
    };
  }

  /**
   * The stuck-input or stuck-inbox notice list took a notice (the harness reports it after the port's own `add`
   * succeeded: the real lists throw when they cannot write, and then nobody hears). Both lists ping. It only fills a
   * gap: a list that reported through {@link OwnerSink.machineAgenda} has said, in its own `ping`, whether it buzzes.
   */
  stuckNoticed(ref: 'warden:input-stuck' | 'warden:inbox-stuck', sessionId: string): void {
    this.touch();
    if (this.seen.has(JSON.stringify(['list', ref]))) return;
    this.record({ path: 'list', key: ref, kind: ref, buzz: 'buzz', text: `${sessionId}: stuck` });
  }

  /** The sweep's `attention.raise`: one escalation on a ferret's board. A refused write reaches nobody. */
  raised(sessionId: string, request: WardenEscalationRaise, outcome: WardenAgendaWrite): void {
    this.touch();
    if (outcome === 'rejected') return;
    this.record({
      path: 'raise',
      key: `${sessionId}|${request.sourceRef}`,
      kind: request.anomalyKind,
      buzz: request.ping ? 'buzz' : 'quiet',
      text: request.subject,
    });
  }

  /** The sweep's `orphans.sync`: the ONE machine item of orphaned cards. It always pings; `undefined` closes it. */
  orphansSynced(item: { readonly subject: string } | undefined): void {
    this.touch();
    if (item === undefined) return;
    this.record({
      path: 'list',
      key: 'warden:orphans',
      kind: 'warden:orphans',
      buzz: 'buzz',
      text: item.subject,
    });
  }

  /**
   * Reads the asks in Asks in EVERY state: the machine's, and each scope named (`ferret:<id>`). A notice that buzzed and
   * was then closed was still heard. An ask buzzes when its urgency is at or above the buzz line, which is what Access reads.
   */
  async fromAsks(asks: AsksApiV2, scopes: readonly string[] = []): Promise<void> {
    this.touch();
    for (const scope of ['machine', ...scopes]) {
      for (const row of await findAll(asks, { in: scope as 'machine', state: [...ASK_STATES] })) {
        const shown = await asks.show(row.id);
        this.record({
          path: 'ask',
          key: String(shown?.raiseKey ?? row.id),
          kind: row.type,
          buzz: row.urgency >= NOTICE_BUZZ_URGENCY ? 'buzz' : 'quiet',
          text: row.title,
        });
      }
    }
  }

  /** Fails, naming everything the owner heard, unless it is what the scenario expected. */
  assertHeard(expectation: OwnerExpectation): void {
    if (this.sweeping > 0)
      throw new Error(
        'a sweep is still running under this sink: what the owner heard so far says nothing about what it will say next (a forgotten await?)',
      );
    if (this.bypassed.length > 0)
      throw new Error(
        `the owner sink was bypassed (${this.bypassed.join(', ')}): a ready-built service tells the owner through ports the sink never sees, so a proof scenario cannot assert on it`,
      );
    const heard = this.heard;
    const fail = (wanted: string): never => {
      throw new Error(`the owner should have heard ${wanted}, but heard ${describeAll(heard)}`);
    };
    switch (expectation.expect) {
      case 'none':
        if (this.reads === 0)
          throw new Error('the owner sink was never read into: nothing was wired to it, so "nothing" proves nothing');
        if (heard.length > 0) fail('nothing');
        return;
      case 'one-request': {
        const [only, ...rest] = heard;
        if (only === undefined || rest.length > 0 || only.kind !== expectation.kind)
          fail(`exactly one ${expectation.kind} request`);
        return;
      }
      case 'quiet-list':
        if (heard.length === 0) fail('the quiet list (use none() when nothing is expected)');
        if (heard.some(entry => entry.path !== 'list' || entry.buzz !== 'quiet')) fail('the quiet list only');
        return;
    }
  }
}

/** How many sweeps one harness ran, and how many of them an assertion has already answered for. */
export interface SweepTally {
  sweeps: number;
  asserted: number;
}

/** Anything that owns a sink: the sweep harness. */
export interface HasOwnerSink {
  readonly sink: OwnerSink;
  /** The harness's own sweep count: each assertion needs a sweep since the last one, so a harness that never ran proves nothing. */
  readonly tally: SweepTally;
}

/** The test in flight, when it runs inside {@link proofTest}. */
let inFlight:
  | {
      asserted: boolean;
      readonly sinks: Set<OwnerSink>;
      readonly held: Map<OwnerSink, number>;
      /** How many sinks existed when the last answer held: one built after it was never asserted. */
      answeredAt?: number;
    }
  | undefined;

/**
 * The scenario's last line: `expectOwnerHeard(subject, none())`. Fails, naming everything the owner heard, when it
 * differs. Inside a {@link proofTest} it also marks the test as having asked the question. It fails when the harness ran
 * no sweep since its last assertion (a sink shared by two harnesses cannot say which one was silent), and when the test
 * built an OwnerSink the asserted one is not (a second sink hears what this one never sees).
 */
export const expectOwnerHeard = (subject: HasOwnerSink | OwnerSink, expectation: OwnerExpectation): void => {
  const sink = subject instanceof OwnerSink ? subject : subject.sink;
  if (!(subject instanceof OwnerSink)) {
    if (subject.tally.sweeps <= subject.tally.asserted)
      throw new Error(
        'this harness ran no sweep since the last assertion, so what the owner heard says nothing about it',
      );
  }
  const others = [...(inFlight?.sinks ?? [])].filter(other => other !== sink);
  if (others.length > 0)
    throw new Error(
      'this test built more than one OwnerSink: share one with harness({ sink }), or what the other one heard is never asserted',
    );
  sink.assertHeard(expectation);
  if (!(subject instanceof OwnerSink)) subject.tally.asserted = subject.tally.sweeps;
  // Only now is the question ASKED: a refusal is not an answer.
  if (inFlight !== undefined) {
    inFlight.asserted = true;
    inFlight.held.set(sink, sink.reads);
    inFlight.answeredAt = inFlight.sinks.size;
  }
};

/**
 * A scenario's test. It fails when the body ends without `expectOwnerHeard`, so the question "who heard?" cannot be
 * left out of a scenario by deleting or commenting out the line. Registered with the scenario's `proofScenario`.
 */
export const runProofTest = async (name: string, body: () => Promise<void> | void): Promise<void> => {
  const run = {
    asserted: false,
    sinks: new Set<OwnerSink>(),
    held: new Map<OwnerSink, number>(),
    answeredAt: undefined as number | undefined,
  };
  inFlight = run;
  try {
    await body();
  } finally {
    inFlight = undefined;
  }
  if (!run.asserted)
    throw new Error(`${name}: the test ended without asserting who the owner heard (expectOwnerHeard)`);
  // Let every act the body left unawaited land before judging: the harness's fakes answer at once, so one tick drains them.
  await new Promise(resolve => setTimeout(resolve, 0));
  for (const [sink, held] of run.held)
    if (sink.reads > held)
      throw new Error(
        `${name}: the owner sink was read into after the last assertion held, so the scenario acted after asking who the owner heard (a sweep or a wrapped port ran again): assert again, or end on the question`,
      );
  const later = [...run.sinks].slice(run.answeredAt ?? run.sinks.size);
  if (later.length > 0)
    throw new Error(
      `${name}: an OwnerSink was built after the last assertion held (a second harness?), and what it heard was never asserted: assert again, or end on the question`,
    );
};
