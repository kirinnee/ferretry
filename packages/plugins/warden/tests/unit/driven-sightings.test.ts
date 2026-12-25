import { describe, it } from 'bun:test';
import should from 'should';
import { enabled, harness, session } from './sweep-harness.ts';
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
      view('d1', { status: 'awaiting_question', lastActivityAt: ago(4_000) }, {}, { hasLiveMonitor: true }),
      view('d2', { status: 'awaiting_user', lastActivityAt: ago(4_000) }),
    ];

    // Act and assert
    should(drivenSightings(sessions, NOW, options)).be.empty();
  });

  it('should leave a ferret that shows no sign of life to the row that is not turned yet: no key, no word from here', () => {
    // Arrange
    const sessions = [view('d1', { status: 'running', startedAt: ago(90) }, {}, { frozenAt: ago(30) })];

    // Act and assert
    should(drivenSightings(sessions, NOW, options)).be.empty();
  });

  it('should see a declared wait that passed its time, a wait for a ferret that is gone, and fresh wreckage', () => {
    // Arrange
    const sessions = [
      view('d1', { status: 'waiting', waiting: { since: ago(120), until: ago(30) } }),
      view('d2', { status: 'waiting', waiting: { since: ago(5), peer: 'ghost' } }),
      view('d3', { status: 'failed', finishedAt: ago(10), reason: 'crashed' }),
    ];

    // Act
    const seen = drivenSightings(sessions, NOW, options);

    // Assert
    should(kinds(seen)).eql(['d1:declared_wait_overdue', 'd2:peer_wait_unanswerable', 'd3:abandoned_wreckage']);
  });

  it('should not call a finished turn wreckage', () => {
    // Arrange
    const sessions = [view('d1', { status: 'failed', finishedAt: ago(10) }, {}, { hasDoneMarker: true })];

    // Act and assert
    should(drivenSightings(sessions, NOW, options)).be.empty();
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
  const sighting: DrivenSighting = {
    sessionId: 'd1',
    kind: 'dead_monitor',
    status: 'running',
    detail: 'status running but no live monitor handle',
    since: ago(3),
  };

  it('should name the ferret, say what was seen, and say that nothing was pressed, started or stopped', () => {
    // Act
    const words = drivenWords(sighting, 'Sub 2-2');

    // Assert
    should(words.subject).containEql('Sub 2-2');
    should(words.context).containEql('no live monitor handle');
    should(words.context).containEql('pressed no key and started, stopped and moved nothing');
    should(drivenWords(sighting, undefined).subject).startWith('A ferret you drive');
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
        },
        open: async () => open,
        close: async ids => {
          closed.push(...ids);
        },
        nameOf: async () => 'Sub 2-2',
      },
    };
  };
  const seen = (sessionId: string, kind: DrivenSighting['kind'] = 'dead_monitor'): DrivenSighting => ({
    sessionId,
    kind,
    status: 'running',
    detail: 'x',
  });

  it('should tell one notice per ferret and kind, and leave one the owner dismissed dismissed', async () => {
    // Arrange
    const h = ports({ [`d2|${drivenRef('dead_monitor')}`]: 'dismissed' }, []);

    // Act
    const result = await tellDriven(h.ports, [seen('d1'), seen('d2'), seen('d3', 'abandoned_wreckage')]);

    // Assert
    should(h.told).eql([
      { sessionId: 'd1', sourceRef: 'warden-driven-seen.dead_monitor' },
      { sessionId: 'd3', sourceRef: 'warden-driven-seen.abandoned_wreckage' },
    ]);
    should(result).eql({ raised: 2, closed: 0 });
  });

  it('should close the notice of a sighting that is gone, and only ours', async () => {
    // Arrange: d1 still seen; d2 moved on; a died-card of another file stands beside them
    const h = ports({}, [
      { id: 'a1', key: `f.d1.${drivenRef('dead_monitor')}` },
      { id: 'a2', key: `f.d2.${drivenRef('dead_monitor')}` },
      { id: 'a3', key: 'f.d2.warden-lead-report.died.abc' },
    ]);

    // Act
    const result = await tellDriven(h.ports, [seen('d1')]);

    // Assert
    should(h.closed).eql(['a2']);
    should(result.closed).equal(1);
    should(DRIVEN_SEEN_KEY.test('f.d2.warden-lead-report.died.abc')).be.false();
  });

  it('should close every notice of ours when nothing is seen any more', async () => {
    // Arrange
    const h = ports({}, [
      { id: 'a1', key: `f.d1.${drivenRef('dead_monitor')}` },
      { id: 'a2', key: `f.d2.${drivenRef('abandoned_wreckage')}` },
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
