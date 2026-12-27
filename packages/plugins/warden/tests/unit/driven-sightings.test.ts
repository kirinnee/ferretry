import { describe, it } from 'bun:test';
import should from 'should';
import {
  detectAnomalies,
  DRIVEN_SEEN_KEY,
  drivenRef,
  drivenSightings,
  drivenWords,
  tellDriven,
  type DrivenSighting,
  type DrivenTellPorts,
  type WardenDetectOptions,
  type WardenSessionConfig,
  type WardenSessionState,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';
import { enabled, harness, session } from './sweep-harness.ts';

const NOW = Date.parse('2026-07-30T12:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const options: WardenDetectOptions = {
  unattendedMs: 15 * 60_000,
  terminalWindowMs: 60 * 60_000,
  susThinkingSeconds: 600,
  susSubprocessSeconds: 900,
};

const view = (
  id: string,
  state: WardenSessionState,
  config: Partial<WardenSessionConfig> = {},
  extras: { hasLiveMonitor?: boolean; hasDoneMarker?: boolean; frozenAt?: string } = {},
): WardenSessionView => ({
  config: { id, mode: 'interactive', createdAt: ago(600), updatedAt: ago(600), ...config },
  state,
  hasLiveMonitor: extras.hasLiveMonitor ?? true,
  hasDoneMarker: extras.hasDoneMarker,
  frozenAt: extras.frozenAt,
});

const kinds = (sightings: readonly DrivenSighting[]): string[] =>
  sightings.map(sighting => `${sighting.sessionId}:${sighting.kind}`);
const calm = { unwatched: false, handled: new Set<string>() };

describe('what the Warden sees of the ferrets the owner drives', () => {
  it('should see a driven ferret that no watcher holds, which the autonomous detector still leaves out whole', () => {
    // Arrange
    const sessions = [view('d1', { status: 'running', startedAt: ago(1) }, {}, { hasLiveMonitor: false })];

    // Act
    const seen = drivenSightings(sessions, NOW, options);

    // Assert
    should(kinds(seen)).eql(['d1:dead_monitor']);
    should(detectAnomalies(sessions, NOW, options).anomalies).be.empty();
  });

  it('should never put an autonomous ferret in the answer', () => {
    // Arrange
    const sessions = [
      view('a1', { status: 'running', startedAt: ago(1) }, { mode: 'auto' }, { hasLiveMonitor: false }),
    ];

    // Act and assert
    should(drivenSightings(sessions, NOW, options)).be.empty();
  });

  it('should leave the idle family alone: a driven ferret may idle however long, and a question may wait', () => {
    // Arrange
    const sessions = [
      view('d1', { status: 'awaiting_question', lastActivityAt: ago(4_000) }),
      view('d2', { status: 'awaiting_user', lastActivityAt: ago(4_000) }),
    ];

    // Act and assert
    should(drivenSightings(sessions, NOW, options)).be.empty();
  });

  it('should see a ferret that shows no sign of life, with its last sign and since when, and nothing more', () => {
    // Arrange
    const sessions = [
      view('d1', { status: 'running', startedAt: ago(90), lastTranscriptAt: ago(40) }, {}, { frozenAt: ago(30) }),
    ];

    // Act
    const seen = drivenSightings(sessions, NOW, options);

    // Assert
    should(kinds(seen)).eql(['d1:agent_frozen']);
    should(seen[0]).containEql({ since: ago(30), lastSeen: ago(40) });
  });

  it('should see a wait past its time and a wait for a ferret that is gone, with what it waits for and since when', () => {
    // Arrange
    const sessions = [
      view('d1', {
        status: 'waiting',
        waiting: { since: ago(120), until: ago(30), condition: 'the build of the site' },
      }),
      view('d2', { status: 'waiting', waiting: { since: ago(5), peer: 'ghost', peerName: 'bob' } }),
    ];

    // Act
    const seen = drivenSightings(sessions, NOW, options);

    // Assert
    should(kinds(seen)).eql(['d1:declared_wait_overdue', 'd2:peer_wait_unanswerable']);
    should(seen[0]).containEql({ condition: 'the build of the site', since: ago(120), until: ago(30) });
    should(seen[1]).containEql({ peer: 'bob', peerKnown: false });
  });

  it('should tell a wait that is both past its time and for an ended ferret once, as the ended ferret', () => {
    // Arrange
    const peer = view('p1', { status: 'completed', finishedAt: ago(500) });
    const waiter = view('d1', {
      status: 'waiting',
      waiting: { since: ago(400), until: ago(300), peer: 'p1', peerName: 'nova' },
    });

    // Act
    const seen = drivenSightings([waiter], NOW, options, [waiter, peer]);

    // Assert
    should(kinds(seen)).eql(['d1:peer_wait_unanswerable']);
    should(seen[0]?.peerKnown).be.true();
  });

  it('should not see a ferret that died or stalled: the revive starts it again or says why not', () => {
    // Arrange
    const sessions = [
      view('d1', { status: 'failed', finishedAt: ago(10), reason: 'crashed' }),
      view('d2', { status: 'stalled', finishedAt: ago(10) }),
    ];

    // Act and assert
    should(drivenSightings(sessions, NOW, options)).be.empty();
  });

  it('should tell nothing about a dead watcher while the whole machine is unwatched: the one machine line says it, not a line per ferret', () => {
    // Arrange: three driven ferrets, none watched
    const sessions = ['d1', 'd2', 'd3'].map(id =>
      view(id, { status: 'running', startedAt: ago(1) }, {}, { hasLiveMonitor: false }),
    );

    // Act and assert
    should(drivenSightings(sessions, NOW, options, sessions, { ...calm, unwatched: true })).be.empty();
    should(drivenSightings(sessions, NOW, options, sessions, calm)).have.length(3);
  });

  it('should leave out a ferret the Warden started again or moved in this very look', () => {
    // Arrange
    const sessions = [
      view('d1', { status: 'waiting', waiting: { since: ago(120), until: ago(30) } }),
      view('d2', { status: 'waiting', waiting: { since: ago(120), until: ago(30) } }),
    ];

    // Act
    const seen = drivenSightings(sessions, NOW, options, sessions, { ...calm, handled: new Set(['d1']) });

    // Assert
    should(kinds(seen)).eql(['d2:declared_wait_overdue']);
  });

  it('should not say a helper has ended while the Warden started it again or the revive may still be about to', () => {
    // Arrange: the driven lead waits for a helper that crashed a minute ago
    const waiter = view('d1', { status: 'waiting', waiting: { since: ago(5), peer: 'h1', peerName: 'bob' } });
    const crashed = view('h1', { status: 'failed', finishedAt: ago(1) }, { mode: 'auto' });

    // Act and assert: the helper was revived in this look, or crashed so lately that the revive may still be starting it
    should(
      drivenSightings([waiter], NOW, options, [waiter, crashed], { ...calm, handled: new Set(['h1']) }),
    ).be.empty();
    should(drivenSightings([waiter], NOW, options, [waiter, crashed], calm)).be.empty();
  });

  it('should say a helper that really stays down has ended, once the revive had its time', () => {
    // Arrange
    const waiter = view('d1', { status: 'waiting', waiting: { since: ago(60), peer: 'h1', peerName: 'bob' } });
    const down = view('h1', { status: 'failed', finishedAt: ago(30) }, { mode: 'auto' });

    // Act and assert
    should(kinds(drivenSightings([waiter], NOW, options, [waiter, down], calm))).eql(['d1:peer_wait_unanswerable']);
  });

  it('should read a peer that is another driven ferret as the known ferret it is', () => {
    // Arrange: the waiter is driven, its peer is a driven ferret that is still running
    const waiter = view('d1', { status: 'waiting', waiting: { since: ago(5), peer: 'd2' } });
    const peer = view('d2', { status: 'running', startedAt: ago(1) });

    // Act and assert
    should(drivenSightings([waiter], NOW, options, [waiter, peer])).be.empty();
  });
});

describe('what the Warden says of them', () => {
  const ended: DrivenSighting = {
    sessionId: 'd1',
    kind: 'peer_wait_unanswerable',
    since: ago(5),
    peer: 'bob',
    peerKnown: true,
  };

  it('should say who waits for whom, since when in Pacific time, and one thing to do, and never the detector’s own words', () => {
    // Act
    const words = drivenWords(ended, 'alvina');

    // Assert
    should(words.subject).equal('alvina waits for an ended ferret');
    should(words.why).match(
      /^alvina waits for bob, and bob has ended\.\nSince .* P[SD]T\. No answer will come from bob\.$/u,
    );
    should(words.howToResolve).equal('Tell alvina in its chat to go on without the answer, or whom to ask.');
    should(words.context).equal('The Warden pressed no key and started, stopped and moved nothing.');
    should(JSON.stringify(words)).not.match(/backstop|monitor handle|not a known session|undefined/u);
  });

  it('should say a peer that is no ferret any more in its own words', () => {
    // Act
    const words = drivenWords({ ...ended, peerKnown: false }, 'alvina');

    // Assert
    should(words.subject).equal('alvina waits for a missing ferret');
    should(words.why).startWith('alvina waits for bob, and there is no such ferret any more.\n');
  });

  it('should say what a wait past its time waits for, leave a missing condition or time out, and never print undefined', () => {
    // Arrange
    const full: DrivenSighting = {
      sessionId: 'd1',
      kind: 'declared_wait_overdue',
      since: ago(120),
      until: ago(30),
      condition: 'the build',
    };

    // Act and assert
    should(drivenWords(full, 'alvina').why).match(
      /^alvina still waits, past its own time\.\nIt waits for: "the build"\. It said until .* P[SD]T, and nothing woke it\.$/u,
    );
    should(drivenWords({ ...full, condition: undefined, until: undefined, since: undefined }, 'alvina').why).equal(
      'alvina still waits, past its own time.\nNothing woke it.',
    );
    should(drivenWords({ ...full, condition: undefined, until: undefined }, 'alvina').why).match(
      /^alvina still waits, past its own time\.\nIt has waited since .* P[SD]T, and nothing woke it\.$/u,
    );
    should(drivenWords(full, 'alvina').howToResolve).equal(
      'Tell alvina in its chat to go on. If the wait is still right, press Got it.',
    );
  });

  it('should say a dead watcher with no time, and a ferret without a name as the ferret you drive', () => {
    // Act
    const words = drivenWords({ sessionId: 'd1', kind: 'dead_monitor' }, undefined);

    // Assert
    should(words.subject).equal('Cannot see if a ferret you drive moves');
    should(words.why).equal('It shows as working, but the last looks saw nothing of it.');
    should(words.howToResolve).startWith('Open it.');
  });
});

describe('telling the owner and taking it back', () => {
  interface Told {
    readonly sessionId: string;
    readonly sourceRef: string;
  }
  const ports = (
    standing: Record<string, 'open' | 'dismissed' | 'none'>,
    open: { id: string; key: string }[],
    accept = true,
  ): { told: Told[]; closed: string[]; ports: DrivenTellPorts } => {
    const told: Told[] = [];
    const closed: string[] = [];
    return {
      told,
      closed,
      ports: {
        standing: async (sessionId, sourceRef) => standing[`${sessionId}|${sourceRef}`] ?? 'none',
        raise: async (sessionId, notice) => {
          told.push({ sessionId, sourceRef: notice.sourceRef });
          return accept;
        },
        open: async () => open,
        close: async ids => {
          closed.push(...ids);
        },
        nameOf: async () => 'Sub 2-2',
        mask: async text => text,
      },
    };
  };
  const dead = (sessionId: string): DrivenSighting => ({ sessionId, kind: 'dead_monitor' });
  const waiting = (sessionId: string, since: string): DrivenSighting => ({
    sessionId,
    kind: 'declared_wait_overdue',
    since,
  });

  it('should tell one notice per ferret and wait, and leave one the owner dismissed dismissed', async () => {
    // Arrange
    const h = ports({ [`d2|${drivenRef(dead('d2'))}`]: 'dismissed' }, []);

    // Act
    const result = await tellDriven(h.ports, [dead('d1'), dead('d2'), waiting('d3', ago(60))]);

    // Assert
    should(h.told.map(told => told.sessionId)).eql(['d1', 'd3']);
    should(result).eql({ raised: 2, closed: 0 });
  });

  it('should tell the NEXT wait of a ferret whose last wait the owner dismissed: "Got it" counts for that wait only', async () => {
    // Arrange: the first wait was dismissed
    const first = waiting('d1', ago(600));
    const second = waiting('d1', ago(60));
    const h = ports({ [`d1|${drivenRef(first)}`]: 'dismissed' }, []);

    // Act
    await tellDriven(h.ports, [first]);
    const again = await tellDriven(h.ports, [second]);

    // Assert
    should(drivenRef(first)).not.equal(drivenRef(second));
    should(again.raised).equal(1);
    should(h.told).eql([{ sessionId: 'd1', sourceRef: drivenRef(second) }]);
  });

  it('should mask the ferret own words BEFORE they are cut: the first part of a secret never stands in a notice', async () => {
    // Arrange: a made-up secret that straddles the cut at 117 characters, and a mask that knows it only whole
    const secret = 'sk-FAKE0123456789ABCDEFGHIJKLMN';
    const condition = `${'a'.repeat(100)} ${secret} and then some more words`;
    const sessions = [view('d1', { status: 'waiting', waiting: { since: ago(120), until: ago(30), condition } })];
    const raised: string[] = [];
    const h = ports({}, []);
    const whole = /sk-[A-Za-z0-9]{20,}/gu;

    // Act
    await tellDriven(
      {
        ...h.ports,
        raise: async (_sessionId, notice) => {
          raised.push(notice.why);
          return true;
        },
        mask: async text => text.replace(whole, '[masked]'),
      },
      drivenSightings(sessions, NOW, options),
    );

    // Assert: no part of the secret, and the cut still keeps the line short
    should(raised).have.length(1);
    should(raised[0]).not.match(/sk-/u);
    should(raised[0]).match(/\[masked\]/u);
  });

  it('should mask a secret of two lines whole: the mask gets the raw words, not words with the line break turned into a space', async () => {
    // Arrange: a made-up key file of three lines that begins before the cut; the mask knows it only as it was written
    const secret = 'FAKE-KEY-LINE-ONE-0123456789\nFAKE-KEY-LINE-TWO-0123456789\nFAKE-KEY-LINE-THREE-0123';
    const condition = `${'a'.repeat(100)} ${secret} in its env`;
    const sessions = [view('d1', { status: 'waiting', waiting: { since: ago(120), until: ago(30), condition } })];
    const raised: string[] = [];
    const h = ports({}, []);

    // Act
    await tellDriven(
      {
        ...h.ports,
        raise: async (_sessionId, notice) => {
          raised.push(notice.why);
          return true;
        },
        mask: async text => text.split(secret).join('[masked]'),
      },
      drivenSightings(sessions, NOW, options),
    );

    // Assert
    should(raised).have.length(1);
    should(raised[0]).not.match(/FAKE-KEY/u);
    should(raised[0]).match(/\[masked\]/u);
  });

  it('should leave words over the bound out whole: they are never cut before the mask, and the mask never sees a cut text', async () => {
    // Arrange: far more words than the bound, a made-up secret begins early and runs past it
    const condition = `the build, with FAKE-SECRET-${'0123456789'.repeat(600)} in its env`;
    const sessions = [view('d1', { status: 'waiting', waiting: { since: ago(120), until: ago(30), condition } })];
    const raised: string[] = [];
    const seenByMask: number[] = [];
    const h = ports({}, []);

    // Act
    await tellDriven(
      {
        ...h.ports,
        raise: async (_sessionId, notice) => {
          raised.push(notice.why);
          return true;
        },
        mask: async text => {
          seenByMask.push(text.length);
          return text;
        },
      },
      drivenSightings(sessions, NOW, options),
    );

    // Assert
    should(raised).have.length(1);
    should(raised[0]).not.match(/FAKE-SECRET|the build/u);
    should(seenByMask).eql([]);
  });

  it('should leave the ferret own words out, and still tell, when the mask fails: nothing unmasked is ever told', async () => {
    // Arrange
    const sessions = [
      view('d1', { status: 'waiting', waiting: { since: ago(120), until: ago(30), condition: 'the build' } }),
    ];
    const raised: string[] = [];
    const h = ports({}, []);

    // Act
    await tellDriven(
      {
        ...h.ports,
        raise: async (_sessionId, notice) => {
          raised.push(notice.why);
          return true;
        },
        mask: async () => {
          throw new Error('the vault is away');
        },
      },
      drivenSightings(sessions, NOW, options),
    );

    // Assert
    should(raised).have.length(1);
    should(raised[0]).not.match(/the build/u);
    should(raised[0]).match(/still waits, past its own time/u);
  });

  it('should tell a ferret whose watcher died AGAIN in a later stretch of work: "Got it" counts for that stretch only', async () => {
    // Arrange: the same ferret, no live watcher, in two different turns (state as the core writes it: a turn number, no turn start time); the owner pressed Got it on the first
    const lost = (turn: number) => [view('d1', { status: 'running', turn }, {}, { hasLiveMonitor: false })];
    const first = drivenSightings(lost(7), NOW, options)[0] as DrivenSighting;
    const second = drivenSightings(lost(8), NOW, options)[0] as DrivenSighting;
    const h = ports({ [`d1|${drivenRef(first)}`]: 'dismissed' }, []);

    // Act
    await tellDriven(h.ports, [first]);
    const again = await tellDriven(h.ports, [second]);

    // Assert
    should(drivenRef(first)).not.equal(drivenRef(second));
    should(again.raised).equal(1);
    should(h.told).eql([{ sessionId: 'd1', sourceRef: drivenRef(second) }]);
  });

  it('should say that Got it holds for that stretch of work only, and tell no time it does not have', () => {
    // Act
    const words = drivenWords({ sessionId: 'd1', kind: 'dead_monitor', turn: 7 }, 'alvina');

    // Assert
    should(words.why).not.match(/since/u);
    should(words.howToResolve).match(/Got it/u);
  });

  it('should keep one key for the same turn seen again, and a turn-less ferret keeps the plain key', () => {
    // Assert
    should(drivenRef({ kind: 'dead_monitor', turn: 7 })).equal(drivenRef({ kind: 'dead_monitor', turn: 7 }));
    should(drivenRef({ kind: 'dead_monitor' })).equal('warden-driven-seen.dead_monitor');
  });

  it('should count a notice the board refused as nothing told', async () => {
    // Arrange
    const h = ports({}, [], false);

    // Act and assert
    should((await tellDriven(h.ports, [dead('d1')])).raised).equal(0);
  });

  it('should close the notice of a sighting that is gone, and only ours', async () => {
    // Arrange: d1 still seen; d2 moved on; a died-card of another file stands beside them
    const h = ports({}, [
      { id: 'a1', key: `f.d1.${drivenRef(dead('d1'))}` },
      { id: 'a2', key: `f.d2.${drivenRef(dead('d2'))}` },
      { id: 'a3', key: 'f.d2.warden-lead-report.died.abc' },
    ]);

    // Act
    const result = await tellDriven(h.ports, [dead('d1')]);

    // Assert
    should(h.closed).eql(['a2']);
    should(result.closed).equal(1);
    should(DRIVEN_SEEN_KEY.test('f.d2.warden-lead-report.died.abc')).be.false();
  });

  it('should close the notice of a wait that ended, even while the ferret waits for something new', async () => {
    // Arrange
    const old = waiting('d1', ago(600));
    const h = ports({}, [{ id: 'a1', key: `f.d1.${drivenRef(old)}` }]);

    // Act
    await tellDriven(h.ports, [waiting('d1', ago(60))]);

    // Assert
    should(h.closed).eql(['a1']);
  });

  it('should close every notice of ours when nothing is seen any more', async () => {
    // Arrange
    const h = ports({}, [
      { id: 'a1', key: `f.d1.${drivenRef(dead('d1'))}` },
      { id: 'a2', key: `f.d2.${drivenRef(waiting('d2', ago(60)))}` },
    ]);

    // Act
    await tellDriven(h.ports, []);

    // Assert
    should(h.closed).eql(['a1', 'a2']);
  });
});

describe('the sweep hands what it saw of the ferrets the owner drives over, and does nothing else about them', () => {
  const drivenGone = () =>
    session({
      id: 'jade',
      mode: 'interactive',
      status: 'running',
      hasLiveMonitor: false,
      state: { startedAt: new Date(NOW - 60_000).toISOString() },
    });

  it('should hand over a dead watcher of a driven ferret, start no investigation and write no flag of the ferret', async () => {
    // Arrange
    const handed: (readonly DrivenSighting[])[] = [];
    const subject = harness({
      config: enabled({ layers: { jev: true, llm: true } }),
      fleet: [drivenGone()],
      driven: { tell: async sightings => void handed.push(sightings) },
    });

    // Act
    const run = await subject.service.run({ force: false });

    // Assert
    should(handed.map(sightings => sightings.map(sighting => `${sighting.sessionId}:${sighting.kind}`))).eql([
      ['jade:dead_monitor'],
    ]);
    should(run.anomalies).be.empty();
    should(subject.spawns).be.empty();
    should(subject.guarded).be.empty();
  });

  it('should hand over nothing while the Warden is off, and say a refusal of the board in the log without stopping the sweep', async () => {
    // Arrange
    let offCalled = false;
    const off = harness({
      config: enabled({ enabled: false }),
      fleet: [drivenGone()],
      driven: {
        tell: async () => {
          offCalled = true;
        },
      },
    });
    const failing = harness({
      config: enabled(),
      fleet: [drivenGone()],
      driven: {
        tell: async () => {
          throw new Error('agenda refused');
        },
      },
    });

    // Act
    await off.service.run({ force: false });
    const run = await failing.service.run({ force: false });

    // Assert
    should(offCalled).be.false();
    should(run.anomalies).be.empty();
    should(failing.journal.map(entry => entry.type)).containEql('fleet.warden_driven_unread');
  });
});
