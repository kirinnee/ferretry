import { NOTICE_BUZZ_URGENCY } from '@ferretry/core-asks/contract/v2';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { findAll } from '../../../daemon/ask-reads.ts';
import type { MachineAgendaPort, MachineRaise } from '../../../daemon/lib/machine-notices.ts';
import type { MoveProposal } from '../../../daemon/lib/move-proposal.ts';
import type { Harness } from '../sweep-harness.ts';

/**
 * The owner-path checker ("sink checker") of the proof suite (docs: site-warden `proof.mdx`, "Who heard").
 *
 * Every scenario ends the same way: who heard? For the owner the only allowed answers are NOTHING, or exactly ONE
 * request. The checker collects every path a Warden act can reach the owner by, so a scenario asserts the answer once
 * instead of listing the ports it remembers:
 *
 *  - `raise`: a card or notice written on a ferret's agenda board (the sweep's `attention.raise`);
 *  - `list`: the machine's standing notices ("these ferrets are stuck…", the orphan list), through `MachineAgendaPort`
 *    or the sweep's orphan port;
 *  - `proposal`: a move the owner is asked to approve (`WardenAutoMovePorts.propose`);
 *  - `ask`: an ask standing open in Asks, read back from the store after the act.
 *
 * and, for each, whether it BUZZES the phone (`push`): a request that says `ping`, or an ask at or above
 * `NOTICE_BUZZ_URGENCY`. A path that cannot tell is `unknown`, which no "quiet" assertion accepts.
 *
 * It wraps the ports the sweep harness already fakes (`sweep-harness.ts`); it is not a second harness. The sweep's own
 * recording ports (`raises`, `orphanItem`) are read with {@link OwnerSink.fromSweep}; the ports a test hands the sweep
 * in (`stuckInput`, `autoMove`, a notice list over {@link OwnerSink.machineAgenda}) report through the sink directly.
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
        this.record({
          path: 'list',
          key: ref,
          kind: ref,
          buzz: request.ping === true ? 'buzz' : 'quiet',
          text: request.subject,
        });
      },
      resolve: async () => undefined,
    };
  }

  /** The sweep's `autoMove.propose` port: a proposal is a request to the owner, and it never buzzes by itself. */
  proposeMove = async (proposal: MoveProposal): Promise<'raised'> => {
    this.record({
      path: 'proposal',
      key: `${proposal.sessionId}|${proposal.from}|${proposal.to}|${proposal.episode}`,
      kind: `move:${proposal.trigger}`,
      buzz: 'unknown',
      text: `${proposal.sessionId}: ${proposal.from} to ${proposal.to}`,
    });
    return 'raised';
  };

  /** Reads what a sweep wrote through the harness's own recording ports. Safe to call after every sweep. */
  fromSweep(subject: Harness): void {
    for (const { sessionId, request } of subject.raises)
      this.record({
        path: 'raise',
        key: `${sessionId}|${request.sourceRef}`,
        kind: request.anomalyKind,
        buzz: request.ping ? 'buzz' : 'quiet',
        text: request.subject,
      });
    const orphans = subject.orphanItem.current;
    if (orphans !== undefined)
      this.record({
        path: 'list',
        key: 'warden:orphans',
        kind: 'warden:orphans',
        // The harness's orphan port keeps the item, not how it was raised; `fromAsks` reads the real buzz.
        buzz: 'unknown',
        text: orphans.subject,
      });
  }

  /**
   * Reads the asks standing open in Asks: the machine's, and each scope named (`ferret:<id>`). An ask buzzes when its
   * urgency is at or above the buzz line, which is what Access reads.
   */
  async fromAsks(asks: AsksApiV2, scopes: readonly string[] = []): Promise<void> {
    for (const scope of ['machine', ...scopes]) {
      for (const row of await findAll(asks, { in: scope as 'machine', state: ['open'] })) {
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
    const heard = this.heard;
    const fail = (wanted: string): never => {
      throw new Error(`the owner should have heard ${wanted}, but heard ${describeAll(heard)}`);
    };
    switch (expectation.expect) {
      case 'none':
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

/** The scenario's last line: `expectOwnerHeard(sink, none())`. Fails, naming everything the owner heard, when it differs. */
export const expectOwnerHeard = (sink: OwnerSink, expectation: OwnerExpectation): void => sink.assertHeard(expectation);
