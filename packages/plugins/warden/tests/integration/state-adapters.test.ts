import { recordWardenAction } from '../../daemon/lib/record-action.ts';
import type { WardenAction } from '../../daemon/lib/protocol.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { ConfigWardenConfigStore } from '../../daemon/adapters/config-store.ts';
import { StateWardenJevCheckLog } from '../../daemon/adapters/jev-checks.ts';
import { FileWardenArtifacts } from '../../daemon/adapters/artifacts.ts';
import { StateWardenReportFiles, reportInstantMs } from '../../daemon/adapters/report-files.ts';
import { WardenReportReader } from '../../daemon/adapters/report-reader.ts';
import {
  MemoryBackedListedNotices,
  StateAutoMoveLedger,
  StateLeadTold,
  StateLeadAnswerCursor,
  StateListedNotices,
  StateMachineMembers,
  StateWardenStateStore,
} from '../../daemon/adapters/state-store.ts';
import { WARDEN_STATE, effectiveWardenConfig } from '../../contract/index.ts';
import { applyWardenConfigPatch, type WardenConfigPatch } from '../../daemon/lib/index.ts';
import { wardenConfig, wardenState } from '../support/kernel.ts';

describe('the sweep memory and the move ledger', () => {
  it('should keep the ledger when the sweep writes and the sweep when the ledger writes', async () => {
    // Arrange
    const state = wardenState();
    const store = new StateWardenStateStore(state);
    const ledger = new StateAutoMoveLedger(state);

    // Act
    await ledger.write({ moves: [{ sessionId: 'f1', at: '2026-11-06T09:00:00.000Z' }] } as never);
    await store.write({ lastSweepAt: '2026-11-06T09:00:00.000Z' } as never);
    await ledger.write({ moves: [] } as never);

    // Assert
    should(((await store.read()) as { lastSweepAt: string }).lastSweepAt).equal('2026-11-06T09:00:00.000Z');
    should(await ledger.read()).eql({ moves: [] });
  });

  it('should preserve an atomic move explanation when a sweep writes an older state snapshot', async () => {
    const state = wardenState();
    const store = new StateWardenStateStore(state);
    const ledger = new StateAutoMoveLedger(state);
    const stale = (await store.read()) as WardenRuntimeState | undefined;
    const action: WardenAction = {
      at: '2026-11-06T09:00:00.000Z',
      sessionId: 'f1',
      action: 'failover',
      outcome: 'held',
      by: 'warden',
      actor: 'auto',
      detail: 'Automatic moves stay off because of your No.',
    };
    await ledger.write({ sessions: { f1: { moves: [], vetoTold: 'rate_limited|a|reset' } } }, [action]);
    await store.write({ ...stale, lastSweepAt: '2026-11-06T09:01:00.000Z' });
    const read = (await store.read()) as WardenRuntimeState;
    should(read.actions).deepEqual([action]);
    should(read.daily?.[0]?.asked.auto).equal(1);
    should(((await ledger.read()) as { sessions: { f1: { vetoTold: string } } }).sessions.f1.vetoTold).equal(
      'rate_limited|a|reset',
    );
  });

  it('should keep the history bound without recounting a row that the newer snapshot already evicted', async () => {
    const state = wardenState();
    const store = new StateWardenStateStore(state);
    const ledger = new StateAutoMoveLedger(state);
    const old: WardenAction = {
      at: '2026-11-06T09:00:00.000Z',
      sessionId: 'old',
      action: 'failover',
      outcome: 'held',
      by: 'warden',
      actor: 'auto',
      detail: 'Old hold.',
    };
    await ledger.write({ sessions: {} }, [old]);
    let newer = (await store.read()) as WardenRuntimeState;
    for (let index = 0; index < 50; index++)
      newer = recordWardenAction(newer, {
        ...old,
        at: new Date(Date.parse(old.at) + (index + 1) * 1000).toISOString(),
        sessionId: 'f' + index,
      });
    await store.write(newer);
    const read = (await store.read()) as WardenRuntimeState;
    should(read.actions).have.length(50);
    should(read.actions?.some(action => action.sessionId === 'old')).be.false();
    should(read.daily?.[0]?.asked.auto).equal(51);
  });

  it('should preserve identical owner acts committed after a stale writer read its first occurrence', async () => {
    const state = wardenState();
    const store = new StateWardenStateStore(state);
    const owner: WardenAction = {
      at: '2026-11-06T09:00:00.000Z',
      sessionId: 'f1',
      action: 'nudge',
      outcome: 'held',
      by: 'owner',
      actor: 'owner',
      detail: 'Nudged it.',
    };
    const stale = recordWardenAction({}, owner);
    state.folder.plant(
      WARDEN_STATE,
      JSON.stringify({
        format: 1,
        ...stale,
        actions: [owner, owner],
        daily: stale.daily?.map(day => ({ ...day, asked: { ...day.asked, owner: 2 } })),
      }),
    );
    await store.write(stale);
    const read = (await store.read()) as WardenRuntimeState;
    should(read.actions).have.length(2);
    should(read.daily?.[0]?.asked.owner).equal(2);
  });

  it('should read nothing before the first sweep, and never the format stamp', async () => {
    // Arrange
    const store = new StateWardenStateStore(wardenState());

    // Act
    const first = await store.read();
    await store.write({ lastSweepAt: '2026-11-06T09:00:00.000Z' } as never);
    const later = (await store.read()) as Record<string, unknown>;

    // Assert
    should(first).be.undefined();
    should(later).not.have.property('format');
  });

  it('should refuse to write over a damaged file instead of starting from nothing', async () => {
    // Arrange
    const state = wardenState();
    state.folder.plant(WARDEN_STATE, '{not json');
    const store = new StateWardenStateStore(state);

    // Act
    const writing = store.write({ lastSweepAt: '2026-11-06T09:00:00.000Z' } as never);

    // Assert
    await writing.then(
      () => should.fail('', '', 'the write should have been refused'),
      (error: Error) => should(error.name).equal('WardenStateDamaged'),
    );
  });
});

describe('what each lead was told', () => {
  it('should persist the pending outbox in the same action write after the first report write fails', async () => {
    for (const action of ['sweep', 'move']) {
      const state = wardenState();
      const update = state.update.bind(state);
      let fail = true;
      state.update = async (...args) => {
        if (fail) {
          fail = false;
          throw new Error('first state write failed');
        }
        return await update(...args);
      };
      const told = new StateLeadTold(state);
      const memory = { incident: { at: '2026-12-18T18:00:00Z', to: 'unsent', pending: true } } as const;
      await told.write(memory).catch(() => undefined);
      if (action === 'move') await new StateAutoMoveLedger(state, told).write({ sessions: {} });
      else await new StateWardenStateStore(state, told).write({ lastSweepAt: '2026-12-18T18:00:00Z' } as never);
      should(await new StateLeadTold(state).read()).eql(memory);
    }
  });

  it('should keep the committed-answer cursor beside every other writer, and fail closed on damage', async () => {
    const state = wardenState();
    const cursor = new StateLeadAnswerCursor(state);
    should(await cursor.read()).be.undefined();
    await cursor.write('cursor');
    await new StateWardenStateStore(state).write({} as never);
    await new StateAutoMoveLedger(state).write({ sessions: {} });
    should(await new StateLeadAnswerCursor(state).read()).equal('cursor');
    should(await new StateWardenStateStore(state).read()).not.have.property('leadAnswersCursor');
    state.folder.plant(WARDEN_STATE, '{not json');
    await cursor.read().then(
      () => should.fail('', '', 'damage must throw'),
      error => should(error.name).equal('WardenStateDamaged'),
    );
    await cursor.write('x').then(
      () => should.fail('', '', 'damage must throw'),
      error => should(error.name).equal('WardenStateDamaged'),
    );
  });
  it('should be kept beside the sweep memory and the ledger, each keeping what the others wrote', async () => {
    // Arrange
    const state = wardenState();
    const told = new StateLeadTold(state);
    const store = new StateWardenStateStore(state);
    const ledger = new StateAutoMoveLedger(state);
    const memory = { 'wren:died:wren@1': { at: '2026-11-06T09:00:00.000Z', to: 'lead', lead: 'boss' } } as const;

    // Act: every writer in turn.
    should(await told.read()).be.undefined();
    await told.write(memory);
    await store.write({ lastSweepAt: '2026-11-06T09:10:00.000Z' } as never);
    await ledger.write({ moves: [] } as never);
    await store.write({ lastSweepAt: '2026-11-06T09:20:00.000Z' } as never);

    // Assert
    should(await told.read()).eql(memory);
    const sweep = (await store.read()) as Record<string, unknown>;
    should(sweep.lastSweepAt).equal('2026-11-06T09:20:00.000Z');
    should(sweep).not.have.property('leadTold');
    should(await ledger.read()).eql({ moves: [] });
  });

  it('should never read a damaged file as nothing told, and never write over it', async () => {
    // Arrange
    const state = wardenState();
    state.folder.plant(WARDEN_STATE, '{not json');
    const told = new StateLeadTold(state);

    // Act, Assert
    await told.read().then(
      () => should.fail('', '', 'the read should have been refused'),
      (error: Error) => should(error.name).equal('WardenStateDamaged'),
    );
    await told.write({}).then(
      () => should.fail('', '', 'the write should have been refused'),
      (error: Error) => should(error.name).equal('WardenStateDamaged'),
    );
  });
});

describe('B187 the members a machine notice listed', () => {
  it('B187 each notice keeps its own members beside the sweep memory and the move ledger', async () => {
    // Arrange
    const state = wardenState();
    const input = new StateMachineMembers(state, 'warden:input-stuck');
    const inbox = new StateMachineMembers(state, 'warden:inbox-stuck');
    const store = new StateWardenStateStore(state);
    const ledger = new StateAutoMoveLedger(state);

    // Act: every writer in turn, so each must keep what the others wrote.
    should(await input.read()).eql({});
    await input.write({ nelly: ['nelly', 'a line', '2026-11-06T09:00:00.000Z'] });
    await inbox.write({ ryu: ['ryu', 'another line', '2026-11-06T09:05:00.000Z'] });
    await store.write({ lastSweepAt: '2026-11-06T09:10:00.000Z' } as never);
    await ledger.write({ moves: [] } as never);

    // Assert
    should(await input.read()).eql({ nelly: ['nelly', 'a line', '2026-11-06T09:00:00.000Z'] });
    should(await inbox.read()).eql({ ryu: ['ryu', 'another line', '2026-11-06T09:05:00.000Z'] });
    const sweep = (await store.read()) as Record<string, unknown>;
    should(sweep.lastSweepAt).equal('2026-11-06T09:10:00.000Z');
    should(sweep).not.have.property('machineNotices');
    should(await ledger.read()).eql({ moves: [] });
  });

  it('B187 a damaged file is never read as no members, and never written over', async () => {
    // Arrange
    const state = wardenState();
    state.folder.plant(WARDEN_STATE, '{not json');
    const members = new StateMachineMembers(state, 'warden:input-stuck');

    // Act, Assert
    await members.read().then(
      () => should.fail('', '', 'the read should have been refused'),
      (error: Error) => should(error.name).equal('WardenStateDamaged'),
    );
    await members.write({}).then(
      () => should.fail('', '', 'the write should have been refused'),
      (error: Error) => should(error.name).equal('WardenStateDamaged'),
    );
  });
});

describe('Jev checks by day', () => {
  const check = (at: string, sessionId = 's1') =>
    ({ at, sessionId, anomalyKind: 'sus_thinking', verdict: 'healthy', confidence: 0.9, costUsd: 0 }) as never;

  it('should hand back the newest checks first across days', async () => {
    // Arrange
    const now = Date.parse('2026-11-06T12:00:00.000Z');
    const log = new StateWardenJevCheckLog(wardenState(), () => now);
    await log.append(check('2026-11-05T10:00:00.000Z', 'a'));
    await log.append(check('2026-11-06T10:00:00.000Z', 'b'));
    await log.append(check('2026-11-06T11:00:00.000Z', 'c'));

    // Act
    const recent = await log.recent(10);

    // Assert
    should(recent.map(entry => entry.sessionId)).eql(['c', 'b', 'a']);
  });

  it('should keep no more than the retention window of days', async () => {
    // Arrange
    const state = wardenState();
    const old = Date.parse('2026-10-01T12:00:00.000Z');
    await new StateWardenJevCheckLog(state, () => old).append(check('2026-10-01T10:00:00.000Z'));

    // Act
    await new StateWardenJevCheckLog(state, () => Date.parse('2026-11-06T12:00:00.000Z')).append(
      check('2026-11-06T10:00:00.000Z'),
    );

    // Assert
    should([...state.folder.files.keys()].filter(path => path.startsWith('jev-checks/'))).eql([
      'jev-checks/2026-11-06.json',
    ]);
  });
});

describe('reports as state files', () => {
  const NAME = '2026-11-06T09-00-00-000Z-f1.md';

  it('should age a report by the instant in its name', () => {
    // Arrange / Act / Assert
    should(reportInstantMs(NAME)).equal(Date.parse('2026-11-06T09:00:00.000Z'));
    should(reportInstantMs('notes.md')).equal(0);
  });

  it('should read a written report back with its provenance on top and list it newest first', async () => {
    // Arrange
    const files = new StateWardenReportFiles(wardenState());
    const reader = new WardenReportReader(files, 'reports');
    const artifacts = new FileWardenArtifacts(files, reader, 'reports');
    const path = artifacts.reportPath('2026-11-06T09:00:00.000Z', 'f1');
    await files.writeTextAtomic(path, 'VERDICT: cleared\n\nit was fine\n');
    await files.writeTextAtomic(artifacts.reportPath('2026-11-06T10:00:00.000Z', 'f2'), 'VERDICT: nudged\n');

    // Act
    const latest = await artifacts.latest();
    const text = await reader.readReportAt(path);

    // Assert
    should(latest?.reportId).equal('2026-11-06T10-00-00-000Z-f2.md');
    should(text).containEql('it was fine');
    should(await reader.readReportAt('reports/../../elsewhere.md')).be.undefined();
  });

  it('should read a missing report as nothing', async () => {
    // Arrange
    const files = new StateWardenReportFiles(wardenState());

    // Act / Assert
    should(await files.readText('reports/absent.md')).be.undefined();
  });
});

describe('warden.yaml through the kernel config write port', () => {
  const door = (applied: unknown[], result: unknown) => {
    return Object.assign(wardenConfig({ caps: { jevUsdPerDay: 5 } }), {
      writeAsOwner: async (_def: unknown, _name: unknown, edit: unknown) => {
        applied.push(edit);
        return result as ConfigWriteOutcome;
      },
      remove: async (): Promise<ConfigWriteOutcome> => ({ kind: 'written', etag: 'fixture', loosened: [] }),
    });
  };

  it('should read the effective settings with the defaults under what the file says', async () => {
    // Arrange
    const store = new ConfigWardenConfigStore(wardenConfig({ enabled: false }));

    // Act
    const read = (await store.read()) as { enabled: boolean; caps: unknown };

    // Assert
    should(read.enabled).equal(false);
    should(read.caps).be.an.Object();
  });

  it('should send only the sub-keys the patch names, the section merged into the file’s own, and say what was held', async () => {
    // Arrange: the save carries the settings as they will be (the ones in effect plus the owner's patch), as the sweep hands it
    const applied: unknown[] = [];
    const store = new ConfigWardenConfigStore(
      door(applied, { kind: 'held', etag: 'e', id: 'warden.yaml@e', sentences: ['a bigger cap waits for you'] }),
    );
    const patch = { caps: { investigationUsdPerDay: 3 } } as WardenConfigPatch;
    const next = applyWardenConfigPatch(effectiveWardenConfig({ caps: { jevUsdPerDay: 5 } } as never), patch);

    // Act
    const held = await store.write(next, patch);

    // Assert: only the named sub-key is sent, the section merged into the file's own (`within`); nothing else is named
    const sent = applied[0] as { patch: Record<string, unknown>; within?: readonly string[] };
    should(sent.patch).eql({ caps: { investigationUsdPerDay: 3 } });
    should(sent.within).eql(['caps']);
    should(held).eql(['a bigger cap waits for you']);
  });

  it('should carry a refusal with the reasons the kernel gave', async () => {
    // Arrange
    const store = new ConfigWardenConfigStore(
      door([], { kind: 'refused', reason: 'schema', issues: [{ message: 'caps.jevDaily must be positive' }] }),
    );

    // Act
    const writing = store.write({} as never, { caps: { jevDaily: -1 } } as never);

    // Assert
    await writing.then(
      () => should.fail('', '', 'should have been refused'),
      (error: unknown) => should((error as Error).message).containEql('caps.jevDaily'),
    );
  });
});

describe('C-109 the members a machine notice last raised', () => {
  it('C-109 are kept beside the sweep memory, the move ledger and the lists, and forgotten with their notice', async () => {
    const state = wardenState();
    const listed = new StateListedNotices(state);
    const store = new StateWardenStateStore(state);
    const input = new StateMachineMembers(state, 'warden:input-stuck');

    await listed.write('warden:input-stuck', ['ryu', 'nelly']);
    await store.write({ lastSweepAt: '2026-11-06T09:10:00.000Z' } as never);
    await input.write({ nelly: ['nelly', 'a line', '2026-11-06T09:00:00.000Z'] });

    should([...(await listed.read('warden:input-stuck'))]).eql(['nelly', 'ryu']);
    should(await store.read()).not.have.property('listedNotices');
    should(await input.read()).have.property('nelly');
    await listed.forget('warden:input-stuck');
    should((await listed.read('warden:input-stuck')).size).equal(0);
  });
});

describe('the members a notice about the Warden itself last raised', () => {
  const damaged = (): ReturnType<typeof wardenState> => {
    const state = wardenState();
    const read = state.read.bind(state);
    const failing = { on: false };
    state.read = (async (...args: Parameters<typeof read>) =>
      failing.on && args[0] === WARDEN_STATE
        ? { ok: false, error: { sentence: 'damaged' } }
        : await read(...args)) as typeof read;
    (state as unknown as { failing: typeof failing }).failing = failing;
    return state;
  };
  const failing = (state: ReturnType<typeof wardenState>) => (state as unknown as { failing: { on: boolean } }).failing;

  it('should read and write the state file while it is readable, so a closed notice stays closed after a restart', async () => {
    const state = damaged();
    const listed = new MemoryBackedListedNotices(new StateListedNotices(state));
    await listed.write('warden:sweep-failing', ['warden:sweep-failing']);
    should([...(await new StateListedNotices(state).read('warden:sweep-failing'))]).eql(['warden:sweep-failing']);
    should([...(await listed.read('warden:sweep-failing'))]).eql(['warden:sweep-failing']);
    await listed.forget('warden:sweep-failing');
    should((await new StateListedNotices(state).read('warden:sweep-failing')).size).equal(0);
  });

  it('should keep its own record while the state file is damaged, instead of failing the notice', async () => {
    const state = damaged();
    const listed = new MemoryBackedListedNotices(new StateListedNotices(state));
    failing(state).on = true;
    should((await listed.read('warden:sweep-failing')).size).equal(0);
    await listed.write('warden:sweep-failing', ['warden:sweep-failing']);
    should([...(await listed.read('warden:sweep-failing'))]).eql(['warden:sweep-failing']);
    await listed.forget('warden:sweep-failing');
    should((await listed.read('warden:sweep-failing')).size).equal(0);
  });
});

describe('a blessings section that does not read strictly survives every sweep write', () => {
  const GOOD = {
    sessionId: 'f-good',
    kinds: ['sus_thinking'],
    status: 'thinking',
    blessedAt: '2026-11-06T09:00:00.000Z',
    expiresAt: '2099-11-06T09:00:00.000Z',
  };
  const seed = async (blessings: unknown) => {
    const state = wardenState();
    await state.update(WARDEN_STATE, () => ({ format: 1 as const, blessings, keepMe: 'x' }) as never);
    return state;
  };
  const onDisk = async (state: ReturnType<typeof wardenState>) =>
    (await state.read(WARDEN_STATE)) as { ok: true; value: { blessings?: unknown; lastSweepAt?: string } };
  const damaged = { 'f-good': GOOD, 'f-bad': { sessionId: 'f-bad', kinds: 'nonsense' } };

  it('should keep the section verbatim across an unrelated sweep write', async () => {
    const state = await seed(damaged);
    const store = new StateWardenStateStore(state);

    await store.write({ lastSweepAt: '2026-11-06T09:01:00.000Z' });

    const read = await onDisk(state);
    should(read.value.blessings).eql(damaged);
    should(read.value.lastSweepAt).equal('2026-11-06T09:01:00.000Z');
  });

  it('should keep the section verbatim across a ledger write that records actions', async () => {
    const state = await seed(damaged);
    const action: WardenAction = {
      at: '2026-11-06T09:00:00.000Z',
      sessionId: 'f1',
      action: 'failover',
      outcome: 'held',
      by: 'warden',
      actor: 'auto',
      detail: 'x',
    };

    await new StateAutoMoveLedger(state).write({ sessions: {} }, [action]);

    should((await onDisk(state)).value.blessings).eql(damaged);
  });

  it('should keep a section that is not a record at all', async () => {
    const state = await seed(['not', 'a', 'record']);

    await new StateWardenStateStore(state).write({ lastSweepAt: '2026-11-06T09:01:00.000Z' });

    should((await onDisk(state)).value.blessings).eql(['not', 'a', 'record']);
  });

  it('should write a section that reads strictly as the sweep holds it', async () => {
    const state = await seed({ 'f-good': GOOD });
    const store = new StateWardenStateStore(state);

    const next = { ...GOOD, sessionId: 'f-next' } as never;
    await store.write({ blessings: { 'f-next': next }, lastSweepAt: '2026-11-06T09:01:00.000Z' });

    should((await onDisk(state)).value.blessings).eql({ 'f-next': next });
  });
});
