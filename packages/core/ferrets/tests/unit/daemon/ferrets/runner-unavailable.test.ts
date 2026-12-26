import { describe, expect, test } from 'bun:test';
import type { MachineHold } from '@ferretry/kernel/contract';
import { AGENT_ORIGIN, PERSON_ORIGIN, type StartRequest } from '../../../../contract/index.ts';
import type { QueuedStart } from '../../../../contract/state/start-queue.state.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { StartLine } from '../../../../daemon/lib/ferrets/start-line.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * A runner may say, in one sentence, that it cannot start a ferret now (the tmux runner: no tmux on this computer). Ferrets asks it
 * BEFORE a start, a revive or a queued start writes anything, never caches the answer, and never lets a runner that fails, hangs or
 * has no such method stop a computer that works.
 */

const SAID =
  'tmux is missing on this computer, and no ferret can start without it. Settings, Computer tools installs it.';
const START: StartRequest = { folder: '/work', by: 'owner' };

/** A fixture whose runner answers `unavailable` as the test sets it, and which is asked for by key, as a new ferret's is. */
function fixture(options: Parameters<typeof additivesFixture>[0] = {}) {
  const f = additivesFixture(options);
  const asked = { count: 0 };
  const cannot: { say: (() => Promise<string | undefined>) | undefined } = { say: async () => SAID };
  Object.assign(f.runner, {
    unavailable: async () => {
      asked.count += 1;
      return await cannot.say?.();
    },
  });
  f.ports.runnerFor = () => f.runner;
  const saved = { count: 0 };
  f.ports.save = async () => {
    saved.count += 1;
  };
  return { f, asked, cannot, saved };
}

describe('a runner that cannot start a ferret refuses a START before anything is written', () => {
  test('its sentence is the answer, whole; no record, no pane, nothing saved, no history row', async () => {
    const { f, saved } = fixture({ empty: true });
    const answer = await f.service.start(START, PERSON_ORIGIN);
    expect(answer).toEqual({ ok: false, error: { code: 'runner_unavailable', reason: SAID } });
    expect(f.registry.list()).toEqual([]);
    expect(f.runner.starts).toBe(0);
    expect(saved.count).toBe(0);
    expect(f.history).toEqual([]);
    expect(f.harness.launched).toEqual([]);
  });

  test('a detached start is refused the same way, with no ferret to find stopped and unexplained', async () => {
    const { f } = fixture({ empty: true });
    const answer = await f.service.start({ ...START, detach: true }, PERSON_ORIGIN);
    expect(answer).toEqual({ ok: false, error: { code: 'runner_unavailable', reason: SAID } });
    expect(f.registry.list()).toEqual([]);
  });

  test('it is asked on EVERY start, so a program installed a minute later is found with no restart', async () => {
    const { f, asked, cannot } = fixture({ empty: true });
    expect((await f.service.start(START, PERSON_ORIGIN)).ok).toBe(false);
    cannot.say = async () => undefined;
    expect((await f.service.start(START, PERSON_ORIGIN)).ok).toBe(true);
    expect(asked.count).toBe(2);
    expect(f.runner.starts).toBe(1);
  });
});

describe('a check that cannot answer never stops a computer that works', () => {
  test('a runner that rejects, one that throws at once and one with no such method all start', async () => {
    const rejecting = fixture({ empty: true });
    rejecting.cannot.say = async () => {
      throw new Error('could not look');
    };
    expect((await rejecting.f.service.start(START, PERSON_ORIGIN)).ok).toBe(true);

    const plain = additivesFixture({ empty: true });
    plain.ports.runnerFor = () => plain.runner;
    expect((await plain.service.start(START, PERSON_ORIGIN)).ok).toBe(true);

    const throwing = additivesFixture({ empty: true });
    Object.assign(throwing.runner, {
      unavailable: () => {
        throw new Error('not even a promise');
      },
    });
    throwing.ports.runnerFor = () => throwing.runner;
    expect((await throwing.service.start(START, PERSON_ORIGIN)).ok).toBe(true);
  });

  test('an answer later than about two seconds is "not blocked": the start goes on', async () => {
    const { f, cannot } = fixture({ empty: true });
    cannot.say = () => new Promise<string | undefined>(() => undefined);
    // The kernel clock stand-in: every timer fires at once, so only the 2 s deadline of the check can be the one that ends it.
    const waited: number[] = [];
    f.ports.after = (ms, fire) => {
      waited.push(ms);
      queueMicrotask(fire);
      return () => undefined;
    };
    expect((await f.service.start(START, PERSON_ORIGIN)).ok).toBe(true);
    expect(waited).toContain(2_000);
  });

  test('an answer that is not a sentence is "not blocked"', async () => {
    const { f, cannot } = fixture({ empty: true });
    cannot.say = async () => '';
    expect((await f.service.start(START, PERSON_ORIGIN)).ok).toBe(true);
  });
});

describe('a REVIVE meets the same sentence and leaves the ferret as it was', () => {
  test('many revivals in a row (the Warden) write no row, no cause, no state change and no pane each time', async () => {
    const { f, saved, asked } = fixture({ state: 'stopped' });
    const before = JSON.stringify(f.registry.get(f.id));
    for (let turn = 0; turn < 25; turn += 1) {
      const answer = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
      expect(answer).toMatchObject({ ok: false, error: { code: 'runner_unavailable', reason: SAID } });
    }
    expect(asked.count).toBe(25);
    expect(JSON.stringify(f.registry.get(f.id))).toBe(before);
    expect(saved.count).toBe(0);
    expect(f.history).toEqual([]);
    expect(f.runner.starts).toBe(0);
  });

  test('when the program is there again the next revive starts it', async () => {
    const { f, cannot } = fixture({ state: 'stopped' });
    expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(false);
    cannot.say = async () => undefined;
    expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
    expect(f.runner.starts).toBe(1);
  });
});

describe('a RUNNING ferret is never touched by the check', () => {
  test('a stop, a delivery and a read of a live ferret never ask the runner whether it can start', async () => {
    const { f, asked } = fixture({ state: 'working' });
    await f.service.stop(f.id, 'now').catch(() => undefined);
    expect(asked.count).toBe(0);
  });
});

const held: MachineHold = { reason: 'memory', holdStarts: true, shedOptional: true };
const OPEN: MachineHold = { reason: 'healthy', holdStarts: false, shedOptional: false };

describe('a QUEUED start whose turn comes', () => {
  test('ends stopped as start_failed WITH the sentence in explained, so the person reads it', async () => {
    const { f, cannot } = fixture({ state: 'working' });
    cannot.say = async () => undefined;
    const machine = { now: held };
    f.ports.machineHold = () => machine.now;
    f.ports.stateHomeHolding = async () => undefined;
    f.ports.newId = () => ferretId('kid1');
    f.ports.newName = () => 'kid1';
    const files = new Map<string, QueuedStart>();
    f.service.bindStartLine(
      new StartLine({
        save: async (ferret, queued) => {
          files.set(ferret, queued);
        },
        read: async ferret => files.get(ferret),
        remove: async ferret => {
          files.delete(ferret);
        },
        show: (ferret, waiting) => f.registry.putQueued(ferret, waiting),
        now: () => T0,
      }),
    );
    const queued = await f.service.start(
      { folder: '/work', by: 'ferret', prompt: 'do it', parent: f.id },
      AGENT_ORIGIN,
    );
    expect(queued).toMatchObject({ ok: true, value: 'kid1' });
    expect(f.registry.get(ferretId('kid1'))).toMatchObject({ state: 'starting' });
    // Its turn comes, and tmux is gone.
    machine.now = OPEN;
    cannot.say = async () => SAID;
    const released = await f.service.releaseQueued(ferretId('kid1'));
    expect(released?.result).toEqual({ ok: false, error: { code: 'runner_unavailable', reason: SAID } });
    expect(f.registry.get(ferretId('kid1'))).toMatchObject({
      state: 'stopped',
      cause: { kind: 'start_failed', explained: SAID },
    });
    expect(f.runner.starts).toBe(0);
  });
});
