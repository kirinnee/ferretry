import { describe, expect, test } from 'bun:test';
import mailboxDaemon from '@ferretry/core-mailbox/daemon';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type {
  FerretHarness,
  FerretId,
  FerretTurnDocument,
  FerretTurns,
  RunnerDelivery,
  TranscriptEntry,
} from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { StatePort } from '@ferretry/kernel/contract';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { err, ok } from '@ferretry/std';
import { CONVERSATION_STATE, ConversationPort } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';
import { StateSendLedger } from '../../../daemon/delivery/adapters/index.ts';
import { parseSessionId } from '../../../daemon/seams/ferret-id.ts';
import { memoryStatePort } from '../../support/state.ts';
import { wardenStandIn } from '../../support/warden-plugin.ts';

/**
 * B188 — "send while Compacting → lots of stuck messages", on a FAKE Claude pane and a driven clock (no tmux).
 *
 * The real conversation daemon half (send path, tracker, ledger over a state port) over a fake Ferrets whose pane is a
 * small model of Claude's composer and of its idle compaction. An IDLE ferret that starts compacting draws
 * `· Compacting conversation…`, and its record says `awaiting_user`, a status that routes a send idle: the message was
 * typed straight into the compacting composer, and a turn document was written for a turn that could not start. A
 * visible compaction now outranks the stored status: the mailbox holds the message, types nothing into the pane, and types it
 * once the compaction is over.
 *
 * Not in this rig, and proved where they live: that the compaction summary is not turn work and that an idle composer
 * holding a draft is an idle prompt for the turn look (`turn-policy.test.ts` and `idle-draft-prompt.test.ts` of
 * Ferrets, `policy.test.ts` of the turns); that the queue holds a message behind a draft (`deliverer.test.ts` of the
 * queue); and the runner's own refusal of a compacting pane, through the real pane parsers (`b188-compaction-send.test.ts`
 * of the terminals plugin, on the fake tmux server).
 */

const F1 = ferretId('f1');
const F2 = ferretId('f2');
const START = '2026-11-10T21:46:00Z';
const MINUTE = 60_000;
const PEER = 'please rerun the catalog suite against the new share links';

class Pane {
  /** Whether the harness shows `Compacting conversation…` over the composer. */
  compacting = false;
  /** Typed through the idle path (`deliver`), in order. */
  readonly typed: string[] = [];
  /** Typed through the harness's own queue (`queue`), in order. */
  readonly queued: string[] = [];
}

class CompactingFerrets extends FakeFerrets {
  readonly pane = new Pane();
  // A ferret that is compacting has a conversation behind it: an empty one reads as unbound (12f9d27c23), which the tracker
  // answers with an "unconfirmed" note to the sender, a thing this rig is not about.
  transcript: TranscriptEntry[] = [
    { id: 'u-0', role: 'user', text: 'the work so far', at: '2026-11-10T21:00:00Z' as Instant },
  ];
  stored: FerretTurnDocument[] = [];
  /** The time the harness writes its user record at: the mailbox holds a peer's message a minute, so it is not the start. */
  now: () => Instant = () => START as Instant;

  override async harness(ferret: FerretId): Promise<FerretHarness | undefined> {
    if ((await this.get(ferret)) === undefined) return undefined;
    const pane = this.pane;
    return {
      deliver: async (delivery: RunnerDelivery) => {
        // The terminals runner's own rule (`paneShowsActiveWork`, a compaction included): a pane at work types nothing.
        if (pane.compacting) return err({ refused: 'not_ready' as const, why: 'busy' as const });
        pane.typed.push(delivery.text);
        // The idle path types, presses Enter and the harness writes its user record for the message.
        this.transcript = [
          ...this.transcript,
          { id: `u-${pane.typed.length}`, role: 'user', text: delivery.text, at: this.now() },
        ];
        return ok('turn-started' as const);
      },
      queue: async text => {
        pane.queued.push(text);
        return ok('held' as const);
      },
      interrupt: async () => ok({ pressed: true, working: false }),
      observe: async () =>
        ok({
          alive: true,
          dead: false,
          promptReady: !pane.compacting,
          activeWork: pane.compacting,
          compacting: pane.compacting,
        }),
      heldAt: async () => ok(undefined),
      transcript: {
        read: async () => this.transcript,
        follow: () => {
          throw new Error('unused');
        },
        find: async () => undefined,
      },
    };
  }

  async turns(ferret: FerretId): Promise<FerretTurns | undefined> {
    if ((await this.get(ferret)) === undefined) return undefined;
    const base: FerretTurns = { list: async () => this.stored };
    return {
      ...base,
      write: async request => {
        const turn = this.stored.length + 2;
        this.stored.push({ turn, text: request.document.trimEnd() });
        return { turn, file: `/state/turns/turn-${String(turn).padStart(3, '0')}.md` };
      },
      writeQueued: async sendId => `/state/channel/queued-${sendId}.md`,
      clearMarkers: async () => undefined,
    };
  }
}

const settle = async (): Promise<void> => {
  for (let round = 0; round < 25; round += 1) await Bun.sleep(0);
};

async function rig(state: StatePort = memoryStatePort(CONVERSATION_STATE)) {
  const ferrets = new CompactingFerrets();
  // The ferret is idle: its record says `awaiting_user`, a status that routes a send idle outside a compaction.
  ferrets.add({ id: F1, state: 'idle' });
  ferrets.add({ id: F2, state: 'idle' });
  const clock = fixedClock(START);
  ferrets.now = () => clock.now();
  const implementation = {
    ...daemon,
    build: (ctx: Parameters<NonNullable<typeof daemon.build>>[0]) => {
      const build = daemon.build;
      if (build === undefined) throw new Error('the conversation daemon half has no build');
      return build({ ...ctx, kernel: { ...ctx.kernel, state } });
    },
  } as typeof daemon;
  const host = await testHost({
    plugins: [mailboxDaemon, implementation, wardenStandIn],
    fakes: { ferrets, asks: new StubAsksV2() },
    clock,
  });
  await settle();
  const api = () => host.provided(ConversationPort);
  const stored = async (sendId: string) =>
    (await new StateSendLedger(state, { now: () => START as Instant }).list(parseSessionId('f1'))).find(
      entry => entry.sendId === sendId,
    );
  const advance = async (totalMs: number, stepMs = 10_000): Promise<void> => {
    for (let spent = 0; spent < totalMs; spent += stepMs) {
      await clock.advance(stepMs);
      await settle();
    }
  };
  return { host, ferrets, api, stored, advance };
}

describe('B188 an idle ferret starts compacting', () => {
  test('B188 a peer send handed over while an idle ferret compacts is kept, typed nowhere, and typed once the compaction is over', async () => {
    const world = await rig();
    const { ferrets, advance } = world;
    ferrets.pane.compacting = true;

    // A peer's message arrives a few seconds into the compaction, and the compaction outlasts the tracker's looks.
    await advance(4_000, 2_000);
    // A blocker is not held to ride with others, so only the compaction keeps it.
    await world.api().send(F1, { kind: 'ferret', ferret: F2 }, { message: PEER, sendId: 's-peer', label: 'blocker' });
    await advance(5 * MINUTE);

    // Owner ruling 2026-11-15: nothing is typed into a compacting pane — not through the idle path, not into the harness's
    // own queue — however long the compaction runs. The send is kept untyped.
    // (The 2-minute stuck notice to the SENDER is its own message, typed to its own pane; only the peer's words count here.)
    const aboutPeer = (texts: readonly string[]) => texts.filter(text => text.includes(PEER));
    expect(aboutPeer(ferrets.pane.queued)).toEqual([]);
    expect(aboutPeer(ferrets.pane.typed)).toEqual([]);
    // No turn document was written for it: a compacting pane is not somewhere a turn starts (the idle route writes one).
    expect(ferrets.stored).toEqual([]);
    // The mailbox is what keeps it: the message waits in the ferret's queue and no ledger row says it was typed.
    expect(await world.stored('s-peer')).toBeUndefined();
    expect((await world.api().queue(F1)).messages.map(entry => [entry.id, entry.state])).toEqual([
      ['s-peer', 'queued'],
    ]);

    // The compaction ends: the mailbox's very next look types it, once, at the idle prompt (its looks back off while a message waits).
    ferrets.pane.compacting = false;
    await advance(2 * MINUTE);
    expect(aboutPeer(ferrets.pane.queued)).toEqual([]);
    expect(aboutPeer(ferrets.pane.typed)).toHaveLength(1);
    await world.host.stop();
  });

  test('B188 a peer send accepted while an idle ferret compacts is told it is queued, and typed once through the idle path when the compaction is over', async () => {
    const world = await rig();
    const { ferrets, advance } = world;
    ferrets.pane.compacting = true;

    await advance(4_000, 2_000);
    const sent = await world
      .api()
      .send(F1, { kind: 'ferret', ferret: F2 }, { message: PEER, sendId: 's-peer', label: 'blocker' });
    await advance(5 * MINUTE);

    // The mailbox holds it: the sender is told it is queued, and nothing reached the pane, by either door.
    expect(sent).toMatchObject({ ok: true, value: { disposition: 'queued' } });
    expect(ferrets.pane.queued).toEqual([]);
    expect(ferrets.pane.typed).toEqual([]);
    // No turn document was written for it: a compacting pane is not somewhere a turn starts.
    expect(ferrets.stored).toEqual([]);

    // The compaction ends: the very next look types it, once, through the idle path.
    ferrets.pane.compacting = false;
    await advance(2 * MINUTE);
    expect(ferrets.pane.typed).toHaveLength(1);
    expect(ferrets.pane.typed[0]).toContain(PEER);
    expect(ferrets.pane.queued).toEqual([]);
    await world.host.stop();
  });

  test('B188 the same send with the compaction over goes the idle path and starts a turn, so only the compaction decided the route', async () => {
    const world = await rig();
    const { ferrets, advance } = world;

    await world.api().send(F1, { kind: 'ferret', ferret: F2 }, { message: PEER, sendId: 's-peer' });
    await advance(5 * MINUTE);

    expect(ferrets.pane.queued).toEqual([]);
    expect(ferrets.pane.typed).toHaveLength(1);
    expect(ferrets.pane.typed[0]).toContain(PEER);
    expect(ferrets.stored).toHaveLength(1);
    await world.host.stop();
  });
});
