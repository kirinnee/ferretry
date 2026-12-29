import { describe, expect, test } from 'bun:test';
import type { MachineHold } from '@ferretry/kernel/contract';
import {
  AGENT_ORIGIN,
  type FerretId,
  LaunchPartsRefusal,
  PERSON_ORIGIN,
  type StartRequest,
} from '../../../../contract/index.ts';
import type { QueuedStart } from '../../../../contract/state/start-queue.state.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { StartLine } from '../../../../daemon/lib/ferrets/start-line.ts';
import { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import type { StartAdmission } from '../../../../daemon/lib/ferrets/start-admission.ts';
import { additivesFixture } from './additives-fixture.ts';

const held = (reason: MachineHold['reason'] = 'memory'): MachineHold => ({
  reason,
  holdStarts: true,
  shedOptional: true,
});
const OPEN: MachineHold = { reason: 'healthy', holdStarts: false, shedOptional: false };
const ASK: StartRequest = { folder: '/work', by: 'ferret', prompt: 'do it', parent: ferretId('fern') };

/** A service whose machine holds starts, a start line over in-memory files, and a ledger of every `start.decide`. */
function lineFixture(max?: number) {
  const f = additivesFixture({ state: 'working' });
  f.ports.stateHomeHolding = async () => undefined;
  const machine = { now: held() as MachineHold };
  f.ports.machineHold = () => machine.now;
  let next = 0;
  f.ports.newId = () => ferretId(`kid${String(++next)}`);
  f.ports.newName = () => `kid${String(next)}`;
  let decided = 0;
  f.ports.decide = async () => {
    decided += 1;
    return { allow: true };
  };
  const files = new Map<string, QueuedStart>();
  const line = new StartLine({
    save: async (ferret, queued) => {
      files.set(ferret, queued);
    },
    read: async ferret => files.get(ferret),
    remove: async ferret => {
      files.delete(ferret);
    },
    show: (ferret, waiting) => f.registry.putQueued(ferret, waiting),
    now: () => T0,
    ...(max === undefined ? {} : { max }),
  });
  f.service.bindStartLine(line);
  return { f, line, files, machine, decides: () => decided };
}

const waitingOf = (f: ReturnType<typeof lineFixture>['f'], id: string) => f.registry.summary(id as FerretId)?.waiting;

describe('a start the machine cannot take yet waits in line', () => {
  test('an agent helper is recorded, shown as waiting, and nothing is launched', async () => {
    const { f, files, line } = lineFixture();
    const started = await f.service.start(ASK, AGENT_ORIGIN);
    expect(started).toMatchObject({ ok: true, value: 'kid1' });
    expect(f.registry.get(ferretId('kid1'))).toMatchObject({ state: 'starting' });
    expect(f.registry.get(ferretId('kid1'))?.handle).toBeUndefined();
    expect(f.runner.starts).toBe(0);
    expect(line.size()).toBe(1);
    expect(waitingOf(f, 'kid1')?.condition).toBe('waits for memory, it is next, starts by itself');
    // its whole request, as decided, is on disk beside it; the brief is there, a credential never is
    expect(files.get('kid1')).toMatchObject({ waitingFor: 'memory', request: { prompt: 'do it', by: 'ferret' } });
    expect(JSON.stringify(files.get('kid1'))).not.toMatch(/token|secret|password/iu);
  });

  test('first come, first served: the second sees one ahead of it, and the numbers move when the first leaves', async () => {
    const { f, line } = lineFixture();
    await f.service.start(ASK, AGENT_ORIGIN);
    await f.service.start(ASK, AGENT_ORIGIN);
    expect(waitingOf(f, 'kid2')?.condition).toBe('waits for memory, 1 ahead of it, starts by itself');
    line.leave(ferretId('kid1'));
    expect(waitingOf(f, 'kid2')?.condition).toBe('waits for memory, it is next, starts by itself');
  });

  test('first come, first served holds when the machine opens: a NEW agent start waits behind the one already waiting, and launches nothing', async () => {
    const { f, line, machine } = lineFixture();
    await f.service.start(ASK, AGENT_ORIGIN);
    machine.now = OPEN;
    const second = await f.service.start(ASK, AGENT_ORIGIN);
    expect(second).toMatchObject({ ok: true, value: 'kid2' });
    expect(f.runner.starts).toBe(0);
    expect(line.entries().map(each => each.id)).toEqual([ferretId('kid1'), ferretId('kid2')]);
    // it says what the line waits for (the head's reason), and its place
    expect(waitingOf(f, 'kid2')?.condition).toBe('waits for memory, 1 ahead of it, starts by itself');
    // a person's own start still goes at once, past the line
    expect((await f.service.start({ ...ASK, by: 'owner' }, PERSON_ORIGIN)).ok).toBe(true);
    expect(f.runner.starts).toBe(1);
    // once the line is empty, an open machine starts at once again
    line.leave(ferretId('kid1'));
    line.leave(ferretId('kid2'));
    expect((await f.service.start(ASK, AGENT_ORIGIN)).ok).toBe(true);
    expect(f.runner.starts).toBe(2);
  });

  test("a person, the Warden, a loop and the board are never put in line: they keep today's answers", async () => {
    const { f, line } = lineFixture();
    expect((await f.service.start({ ...ASK, by: 'owner' }, PERSON_ORIGIN)).ok).toBe(true);
    for (const by of ['warden', 'loop', 'board'] as const)
      expect(await f.service.start({ ...ASK, by }, AGENT_ORIGIN)).toMatchObject({
        ok: false,
        error: { code: 'runner_unavailable' },
      });
    expect(line.size()).toBe(0);
  });

  test('a full line refuses as before, and a start with nobody to wait for it keeps the refusal', async () => {
    const { f, line } = lineFixture(1);
    expect((await f.service.start(ASK, AGENT_ORIGIN)).ok).toBe(true);
    expect(await f.service.start(ASK, AGENT_ORIGIN)).toMatchObject({
      ok: false,
      error: { code: 'runner_unavailable' },
    });
    expect(line.size()).toBe(1);
    const bare = additivesFixture({ state: 'working' });
    bare.ports.stateHomeHolding = async () => undefined;
    bare.ports.machineHold = () => held();
    expect(await bare.service.start(ASK, AGENT_ORIGIN)).toMatchObject({
      ok: false,
      error: { code: 'runner_unavailable' },
    });
  });

  test("a queued helper counts against its lead like a starting one (the lead's own count reads the record)", async () => {
    const { f } = lineFixture();
    await f.service.start(ASK, AGENT_ORIGIN);
    await f.service.start(ASK, AGENT_ORIGIN);
    const children = f.registry
      .list()
      .filter(record => record.parent === ferretId('fern') && record.state !== 'stopped');
    expect(children).toHaveLength(2);
  });
});

describe('its turn comes', () => {
  test('a same-process stop during an early release lookup cannot erase the already admitted decision', async () => {
    const { f, decides } = lineFixture();
    const entered = Promise.withResolvers<void>();
    const unblock = Promise.withResolvers<void>();
    let releasing = false;
    f.ports.runtimeStart = async () => {
      if (releasing) {
        entered.resolve();
        await unblock.promise;
      }
      return { ok: true, harness: 'claude-code' };
    };
    await f.service.start({ ...ASK, runtime: 'r' }, AGENT_ORIGIN);
    releasing = true;
    const pending = f.service.releaseQueued(ferretId('kid1'));
    await entered.promise;
    await f.service.stop(ferretId('kid1'), 'now', 'cancel during runtime lookup');
    unblock.resolve();
    expect((await pending)?.result.ok).toBe(false);
    expect(decides()).toBe(1);
    expect(f.runner.starts).toBe(0);
    expect(waitingOf(f, 'kid1')).toBeUndefined();
  });

  for (const moment of ['before release', 'during decision']) {
    test(`a real runtime repoint ${moment} cannot launch a different identity from the one checked`, async () => {
      const { f, line } = lineFixture();
      await f.service.start({ ...ASK, runtime: 'before' }, AGENT_ORIGIN);
      const rename = { from: 'before', to: 'after', fromWrapper: '/before', toWrapper: '/after' };
      const service = moment === 'before release' ? f.service : new FerretsService(f.registry, f.tokens, f.ports);
      service.bindStartLine(line);
      if (moment === 'before release') await service.repointRuntime(rename);
      else
        f.ports.decide = async () => {
          await service.repointRuntime(rename);
          return { allow: true };
        };
      const released = await service.releaseQueued(ferretId('kid1'));
      expect(released?.result).toMatchObject({
        ok: false,
        error: {
          code: 'refused',
          reason: 'its runtime, harness or login changed while it waited to start, so it did not start; ask again',
        },
      });
      expect(f.runner.starts).toBe(0);
      expect(f.registry.get(ferretId('kid1'))).toMatchObject({ runtime: 'after', state: 'stopped' });
      expect(line.has(ferretId('kid1'))).toBe(false);
    });
  }

  test('a decision is remembered before a visible queue entry can be released while its journal write is pending', async () => {
    const { f, decides } = lineFixture();
    const journal = Promise.withResolvers<void>();
    const unblocked = Promise.withResolvers<void>();
    const releasing = Promise.withResolvers<void>();
    let writing = false;
    f.ports.history = async (_id, kind) => {
      if (kind !== 'start.queued') return;
      writing = true;
      journal.resolve();
      await unblocked.promise;
    };
    const harness = Object.assign(f.harness, {
      runnerFor: async () => {
        if (writing) releasing.resolve();
        return 'tmux' as const;
      },
    });
    f.ports.harness = () => harness;
    const started = f.service.start(ASK, AGENT_ORIGIN);
    await journal.promise;
    const released = f.service.releaseQueued(ferretId('kid1'));
    await releasing.promise; // runner selection follows the decision, before its serial launch waits for the journal
    const decisionsBeforeJournal = decides();
    unblocked.resolve();
    expect((await started).ok).toBe(true);
    expect((await released)?.result.ok).toBe(true);
    expect(decisionsBeforeJournal).toBe(1);
    expect(f.runner.starts).toBe(1);
  });

  test('a stop clears decision words immediately and a fast-mode retry cannot restore them after cancellation', async () => {
    const { f, line } = lineFixture();
    await f.service.start({ ...ASK, options: { fast: true } }, AGENT_ORIGIN);
    const restored = new FerretsService(f.registry, f.tokens, f.ports);
    restored.bindStartLine(line);
    const entered = Promise.withResolvers<void>();
    const unblock = Promise.withResolvers<void>();
    let calls = 0;
    let retryWait: unknown = 'not retried';
    f.ports.decide = async () => {
      if (++calls === 1) {
        entered.resolve();
        await unblock.promise;
        return { allow: false, code: 'fast_unverified', reason: 'fast cannot be verified' };
      }
      retryWait = waitingOf(f, 'kid1');
      return { allow: true };
    };
    const released = restored.releaseQueued(ferretId('kid1'));
    await entered.promise;
    await restored.stop(ferretId('kid1'), 'now', 'cancel while deciding');
    const stopped = f.registry.summary(ferretId('kid1'));
    unblock.resolve();
    await released;
    expect(stopped?.state).toBe('stopped');
    expect(stopped?.waiting).toBeUndefined();
    expect(retryWait).toBeUndefined();
    expect(waitingOf(f, 'kid1')).toBeUndefined();
    expect(f.runner.starts).toBe(0);
  });

  for (const outcome of ['started', 'refused', 'launch-failed', 'thrown', 'stopped'] as const) {
    test(`a restored release keeps its queue words during the decision and clears them when ${outcome}`, async () => {
      const { f, line, files, machine } = lineFixture();
      await f.service.start(ASK, AGENT_ORIGIN);
      machine.now = OPEN;
      const restored = new FerretsService(f.registry, f.tokens, f.ports);
      restored.bindStartLine(line);
      let decisionWait: string | undefined;
      let decisionLineSize: number | undefined;
      let launchWait: unknown = 'not launched';
      const start = f.runner.start.bind(f.runner);
      f.runner.start = async spec => {
        launchWait = waitingOf(f, 'kid1');
        return await start(spec);
      };
      f.ports.decide = async () => {
        decisionWait = waitingOf(f, 'kid1')?.condition;
        decisionLineSize = line.size();
        if (outcome === 'thrown') throw new Error('the decision source failed');
        if (outcome === 'refused') return { allow: false, reason: 'no longer admitted' };
        if (outcome === 'stopped') await restored.stop(ferretId('kid1'), 'now', 'cancelled during release');
        return { allow: true };
      };
      if (outcome === 'launch-failed')
        f.ports.launchParts = () => [
          {
            required: true,
            parts: async () => {
              throw new LaunchPartsRefusal('launch refused');
            },
          },
        ];
      const done = await restored.releaseQueued(ferretId('kid1'));
      expect(decisionWait).toBe('waits for memory, it is next, starts by itself');
      expect(decisionLineSize).toBe(0); // the next tick cannot take it again
      expect(done?.result.ok).toBe(outcome === 'started');
      if (outcome === 'started') expect(launchWait).toBeUndefined();
      expect(waitingOf(f, 'kid1')).toBeUndefined();
      expect(line.has(ferretId('kid1'))).toBe(false);
      expect(files.size).toBe(0);
      expect(f.registry.get(ferretId('kid1'))?.state).toBe(outcome === 'started' ? 'working' : 'stopped');
    });
  }

  test('released: it is launched, leaves the line and its words, and is not decided twice', async () => {
    const { f, line, files, machine, decides } = lineFixture();
    await f.service.start(ASK, AGENT_ORIGIN);
    expect(decides()).toBe(1);
    machine.now = OPEN;
    const done = await f.service.releaseQueued(ferretId('kid1'));
    expect(done?.result).toMatchObject({ ok: true, value: 'kid1' });
    expect(done?.left.waitingFor).toBe('memory');
    expect(f.runner.starts).toBe(1);
    expect(line.size()).toBe(0);
    expect(files.size).toBe(0);
    expect(waitingOf(f, 'kid1')).toBeUndefined();
    expect(decides()).toBe(1);
  });

  test('released after a long wait, its start begins at the release: the wait is not a slow start', async () => {
    const { f, machine } = lineFixture();
    await f.service.start(ASK, AGENT_ORIGIN);
    const queuedAt = f.registry.get(ferretId('kid1'))?.stateAt;
    const later = new Date(Date.parse(T0) + 6 * 60_000).toISOString() as typeof T0;
    f.ports.now = () => later;
    machine.now = OPEN;
    expect((await f.service.releaseQueued(ferretId('kid1')))?.result.ok).toBe(true);
    expect(queuedAt).toBe(T0);
    expect(f.registry.get(ferretId('kid1'))?.stateAt).toBe(later);
  });

  test('a start that cannot go on at its turn is settled stopped, with nothing left in the line', async () => {
    const { f, line, files, machine } = lineFixture();
    await f.service.start(ASK, AGENT_ORIGIN);
    machine.now = OPEN;
    f.ports.harness = () => undefined;
    const done = await f.service.releaseQueued(ferretId('kid1'));
    expect(done?.result.ok).toBe(false);
    expect(f.registry.get(ferretId('kid1'))?.state).toBe('stopped');
    expect(line.size()).toBe(0);
    expect(files.size).toBe(0);
    expect(f.runner.starts).toBe(0);
  });

  test('a start whose request cannot be written is settled stopped, never left starting with nothing to start it', async () => {
    const { f, line } = lineFixture();
    f.service.bindStartLine(
      new StartLine({
        save: async () => {
          throw new Error('disk full');
        },
        read: async () => undefined,
        remove: async () => {},
        show: () => {},
        now: () => T0,
      }),
    );
    expect(await f.service.start(ASK, AGENT_ORIGIN)).toMatchObject({ ok: false, error: { code: 'failed' } });
    expect(f.registry.get(ferretId('kid1'))?.state).toBe('stopped');
    expect(f.registry.get(ferretId('kid1'))?.cause).toEqual({
      kind: 'start_failed',
      explained: 'the machine is full and this start could not be put in line, so it did not start',
    });
    expect(f.runner.starts).toBe(0);
    expect(line.size()).toBe(0);
  });

  test('a request that cannot be read back at its turn, or a start that throws, settles the ferret stopped', async () => {
    const unread = lineFixture();
    await unread.f.service.start(ASK, AGENT_ORIGIN);
    unread.files.clear();
    unread.machine.now = OPEN;
    const lost = await unread.f.service.releaseQueued(ferretId('kid1'));
    expect(lost?.result).toMatchObject({ ok: false, error: { code: 'failed' } });
    expect(unread.f.registry.get(ferretId('kid1'))?.state).toBe('stopped');
    expect(unread.line.size()).toBe(0);

    const thrown = lineFixture();
    await thrown.f.service.start(ASK, AGENT_ORIGIN);
    thrown.machine.now = OPEN;
    thrown.f.ports.harness = () => {
      throw new Error('the harness plugin broke');
    };
    const broke = await thrown.f.service.releaseQueued(ferretId('kid1'));
    expect(broke?.result).toMatchObject({ ok: false, error: { code: 'failed' } });
    expect(thrown.f.registry.get(ferretId('kid1'))?.state).toBe('stopped');
    expect(thrown.f.runner.starts).toBe(0);
  });

  test('with no start line bound there is nothing to release', async () => {
    const bare = additivesFixture({ state: 'working' });
    expect(await bare.service.releaseQueued(ferretId('kid1'))).toBeUndefined();
  });

  test('a stop that came first stands: it launches nothing and the release finds nothing waiting', async () => {
    const { f, line, files } = lineFixture();
    await f.service.start(ASK, AGENT_ORIGIN);
    await f.service.stop(ferretId('kid1'), 'now', 'cancelled');
    expect(f.registry.get(ferretId('kid1'))?.state).toBe('stopped');
    expect(line.size()).toBe(0);
    expect(files.size).toBe(0);
    expect(waitingOf(f, 'kid1')).toBeUndefined();
    expect(await f.service.releaseQueued(ferretId('kid1'))).toBeUndefined();
    expect(f.runner.starts).toBe(0);
  });

  test('a stop that settles the record while its turn is being served wins: no pane is opened for a stopped ferret', async () => {
    const { f, files, machine } = lineFixture();
    await f.service.start(ASK, AGENT_ORIGIN);
    machine.now = OPEN;
    const waiting = f.registry.get(ferretId('kid1'));
    if (waiting === undefined) throw new Error('the queued ferret is recorded');
    // The stop's settle lands after the line handed the ferret over and before its launch gate (the ferret's own queue).
    f.registry.put({ ...waiting, state: 'stopped', stateAt: T0 });
    const done = await f.service.releaseQueued(ferretId('kid1'));
    expect(done?.result).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(f.runner.starts).toBe(0);
    expect(f.registry.get(ferretId('kid1'))?.state).toBe('stopped');
    expect(files.size).toBe(0);
  });
});

describe('a caller cannot dress a start as one that was already decided', () => {
  test("`released` and `queue` in a caller's admission are dropped: the start is decided and waits like any other", async () => {
    const { f, decides } = lineFixture();
    const forged = { released: {}, queue: 'disk' } as unknown as StartAdmission;
    await f.service.start(ASK, AGENT_ORIGIN, forged);
    expect(decides()).toBe(1);
    expect(waitingOf(f, 'kid1')?.condition).toBe('waits for memory, it is next, starts by itself');
  });
});
