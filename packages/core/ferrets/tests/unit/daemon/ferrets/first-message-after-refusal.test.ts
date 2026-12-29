import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { PERSON_ORIGIN, type FerretId, type FerretRecord } from '../../../../contract/index.ts';
import type { LaunchGuard } from '../../../../daemon/lib/ferrets/launch-steps.ts';
import { turnFileInstruction } from '../../../../daemon/lib/protocol/turn-handoff.ts';
import { IDS, turnFile, world, type World } from '../../../support/daemon/deliver-turns-world.ts';

/**
 * A start that was REFUSED before its first task was typed (the repository-files approval is the real one) owes that
 * task: when it finally starts, by a resume, the first message arrives once, the way a start would have typed it, and
 * never a second time. A doubt types nothing. The effect ledger decides; the service only proves nothing ever ran.
 * Fixture values only.
 */

const TASK = 'Say hello from hookrepo';
const ID = IDS[0] as FerretId;

/** A launch step whose guard refuses the next `refusals` launches, then allows. */
function refusing(w: World, refusals: number): { readonly asked: () => number } {
  let left = refusals;
  let asked = 0;
  const guard: LaunchGuard = {
    id: 'fixture-approval',
    beforePane: async () => {
      asked += 1;
      if (left > 0) {
        left -= 1;
        return { allow: false, code: 'refused', reason: 'the repository files wait for an approval' };
      }
      return { allow: true };
    },
  };
  (w.ports as { launchSteps: unknown }).launchSteps = { sealed: () => true, stores: () => [], guards: () => [guard] };
  return { asked: () => asked };
}

const startRefused = async (w: World, extra: Record<string, unknown> = {}) => {
  const result = await w.service.start({ folder: '/work', by: 'owner', prompt: TASK, ...extra }, PERSON_ORIGIN);
  expect(result.ok).toBe(false);
  expect(w.registry.get(ID)?.state).toBe('stopped');
  expect(w.registry.get(ID)?.cause?.kind).toBe('start_failed');
  expect(w.runner.deliveries).toHaveLength(0);
};

const resume = async (w: World, message?: string) =>
  await w.service.resume(ID, message, { origin: PERSON_ORIGIN, automatic: true });

const typed = (w: World) => w.runner.deliveries.map(delivery => delivery.delivery.text);
const queued = (w: World) => w.runner.queued.map(held => held.text);
const first = (w: World) => turnFileInstruction(turnFile(w, ID, 1));

describe('a refused start gets its first message once, when it finally starts', () => {
  test('RED on the base: refused, then approved (a resume with no message) types the assigned task, once', async () => {
    const w = await world();
    refusing(w, 1);
    await startRefused(w);

    expect((await resume(w)).ok).toBe(true);

    expect(typed(w)).toEqual([first(w)]);
    expect(w.registry.get(ID)?.state).toBe('working');
    // The task was settled by the ledger: a replay of the start types nothing.
    expect(await w.files.port.admitFirstTurn?.(ID, TASK)).toBe('settled');
  });

  test('the page is told that the message is kept exactly while a Resume would send it, and asking changes nothing', async () => {
    const w = await world();
    refusing(w, 2);
    expect(await w.service.firstMessageKept(ID)).toEqual({});
    await startRefused(w);
    expect(await w.service.firstMessageKept(ID)).toEqual({ messageKept: true });
    expect((await resume(w)).ok).toBe(false);
    expect(await w.service.firstMessageKept(ID)).toEqual({ messageKept: true });
    expect(w.runner.deliveries).toHaveLength(0);

    expect((await resume(w)).ok).toBe(true);
    expect(typed(w)).toEqual([first(w)]);
    expect(await w.service.firstMessageKept(ID)).toEqual({});
    // It ran and was stopped, and then a Resume failed: the first message went out long ago.
    await w.service.stop(ID, 'now');
    expect(await w.service.firstMessageKept(ID)).toEqual({});
    refusing(w, 1);
    expect((await resume(w)).ok).toBe(false);
    expect(w.registry.get(ID)?.cause).toEqual({
      kind: 'start_failed',
      explained: 'the repository files wait for an approval',
    });
    expect(await w.service.firstMessageKept(ID)).toEqual({});
  });

  test('a start without a message keeps none', async () => {
    const w = await world();
    refusing(w, 1);
    await startRefused(w, { prompt: undefined });
    expect(await w.service.firstMessageKept(ID)).toEqual({});
  });

  test('a later stop and resume is an ordinary revive: the first task is not typed again', async () => {
    const w = await world();
    refusing(w, 1);
    await startRefused(w);
    expect((await resume(w)).ok).toBe(true);
    await w.service.stop(ID, 'now');

    expect((await resume(w, 'Carry on.')).ok).toBe(true);

    expect(typed(w)).toEqual([first(w), turnFileInstruction(turnFile(w, ID, 2))]);
    expect(await readFile(turnFile(w, ID, 2), 'utf8')).toContain('Carry on.');
  });

  test('1 a resume that brings a message of its own: the task first, then the message as turn 2, each once', async () => {
    const w = await world();
    const gate = refusing(w, 1);
    await startRefused(w);

    expect((await resume(w, 'Also check the readme.')).ok).toBe(true);

    expect(gate.asked()).toBe(2);
    expect(typed(w)).toEqual([first(w)]);
    expect(queued(w)).toEqual([turnFileInstruction(turnFile(w, ID, 2))]);
    expect(await readFile(turnFile(w, ID, 2), 'utf8')).toContain('Also check the readme.');
  });

  test('a stop pressed while the first task still waits for a screen: nothing is typed; a Resume is then an ordinary one, as after any stop by hand', async () => {
    const w = await world();
    const looking = Promise.withResolvers<void>();
    const deliver = w.runner.deliver.bind(w.runner);
    w.runner.deliver = async () => {
      looking.resolve();
      return await new Promise(() => {});
    };
    const started = w.service.start({ folder: '/work', by: 'owner', prompt: TASK }, PERSON_ORIGIN);
    await looking.promise;
    await w.service.stop(ID, 'now');
    expect((await started).ok).toBe(false);
    expect(w.registry.get(ID)?.state).toBe('stopped');
    expect(w.registry.get(ID)?.cause?.kind).toBe('stopped');

    w.runner.deliver = deliver;
    expect(typed(w)).toEqual([]);
    // The rule that was there: who stops a ferret before it ran has taken its task back, and says anew what it shall do.
    expect((await resume(w, 'Do this instead.')).ok).toBe(true);
    expect(typed(w)).toHaveLength(1);
    expect(typed(w)[0]).toContain(turnFile(w, ID, 2));
    expect(await readFile(turnFile(w, ID, 2), 'utf8')).toContain('Do this instead.');
  });

  test('a stop pressed while the task is typed: the message behind it is not typed, and its sender is told', async () => {
    const w = await world();
    refusing(w, 1);
    await startRefused(w);
    const deliver = w.runner.deliver.bind(w.runner);
    let stopped: Promise<void> | undefined;
    w.runner.deliver = async (handle, delivery, ferret) => {
      const outcome = await deliver(handle, delivery, ferret);
      stopped = w.service.stop(ID, 'now');
      return outcome;
    };
    const resumed = await resume(w, 'Also check the readme.');
    await stopped;
    expect(typed(w)).toEqual([first(w)]);
    expect(queued(w)).toEqual([]);
    expect(resumed.ok ? '' : resumed.error.reason).toContain('send it again');
    expect(w.registry.get(ID)?.state).toBe('stopped');
  });

  test('5 refused twice, then approved: a refused resume writes no turn, and the task still arrives once', async () => {
    const w = await world();
    refusing(w, 2);
    await startRefused(w);

    expect((await resume(w, 'Also check the readme.')).ok).toBe(false);
    expect(w.registry.get(ID)?.cause?.kind).toBe('start_failed');
    expect(w.runner.deliveries).toHaveLength(0);
    // Only the assigned task is on disk: the refused resume invented no turn 2 that would end the proof.
    expect(await w.files.port.turns?.(ID, { strict: true })).toHaveLength(1);

    expect((await resume(w, 'Also check the readme.')).ok).toBe(true);
    expect(typed(w)).toEqual([first(w)]);
    expect(queued(w)).toEqual([turnFileInstruction(turnFile(w, ID, 2))]);
  });

  test('5 approve and Resume at the same moment: once', async () => {
    const w = await world();
    refusing(w, 1);
    await startRefused(w);

    const results = await Promise.all([resume(w), resume(w), resume(w, 'Again.')]);

    expect(results.every(result => result.ok)).toBe(true);
    expect(typed(w).filter(text => text === first(w))).toHaveLength(1);
    expect(typed(w)).toEqual([first(w)]);
  });

  test('the daemon restarts between the refusal and the approval: the task still arrives once', async () => {
    const before = await world();
    refusing(before, 1);
    await startRefused(before);

    const after = await world(before.registry.list() as FerretRecord[], before.reuse);
    refusing(after, 0);
    expect((await resume(after)).ok).toBe(true);
    expect(typed(after)).toEqual([first(after)]);
    await after.service.stop(ID, 'now');
    expect((await resume(after)).ok).toBe(true);
    expect(typed(after).filter(text => text === first(after))).toHaveLength(1);
  });

  test('2 a start whose pane opened but whose typing failed before the ledger began is owed the same way', async () => {
    const w = await world();
    refusing(w, 0);
    const deliver = w.runner.deliver.bind(w.runner);
    let broken = true;
    w.runner.deliver = async (...args: Parameters<typeof deliver>) => {
      if (broken) throw new Error('the pane died before the first key');
      return await deliver(...args);
    };
    const result = await w.service.start({ folder: '/work', by: 'owner', prompt: TASK }, PERSON_ORIGIN);
    expect(result.ok).toBe(false);
    expect(w.registry.get(ID)?.state).toBe('stopped');
    broken = false;

    expect((await resume(w)).ok).toBe(true);

    expect(typed(w)).toEqual([first(w)]);
  });
});

describe('a doubt types nothing of the first task', () => {
  const refusedThenDoubt = async (change: (record: FerretRecord) => FerretRecord) => {
    const w = await world();
    refusing(w, 1);
    await startRefused(w);
    w.registry.put(change(w.registry.get(ID) as FerretRecord));
    expect((await resume(w)).ok).toBe(true);
    return w;
  };

  test('3 a ferret that has launched before (an old or converted record, a fork, a moved one) is never handed the first task', async () => {
    const w = await refusedThenDoubt(record => ({ ...record, launchCount: 1 }));
    expect(typed(w)).not.toContain(first(w));
    const kept = await refusedThenDoubt(record => ({
      ...record,
      launches: [{ at: record.stateAt, fresh: true }],
    }));
    expect(typed(kept)).not.toContain(first(kept));
  });

  test('3 a record that names a conversation is never handed the first task', async () => {
    const w = await refusedThenDoubt(record => ({ ...record, harnessConversation: 'conv-old' }));
    expect(typed(w)).not.toContain(first(w));
  });

  test('3 / 6 a record that was not left by a refused start (the owner stopped it, an old record) is never handed it', async () => {
    const w = await refusedThenDoubt(record => ({ ...record, cause: { kind: 'stopped' } }));
    expect(typed(w)).not.toContain(first(w));
    const bare = await refusedThenDoubt(({ cause: _gone, ...record }) => record as FerretRecord);
    expect(typed(bare)).not.toContain(first(bare));
  });

  test('3 a first turn that has a later turn, or an author, is not the start’s own task', async () => {
    const w = await world();
    refusing(w, 1);
    await startRefused(w);
    await w.files.port.writeTurn?.(ID, 'A person wrote this.', { kind: 'owner' } as never);
    expect((await resume(w)).ok).toBe(true);
    expect(typed(w)).not.toContain(first(w));
  });

  test('4 a first turn that began and never settled is never typed again', async () => {
    const w = await world();
    refusing(w, 1);
    await startRefused(w);
    expect(await w.files.port.admitFirstTurn?.(ID, TASK)).toBe('perform');

    expect((await resume(w)).ok).toBe(true);

    expect(typed(w)).not.toContain(first(w));
  });

  test('4 a first turn that was settled is never typed again', async () => {
    const w = await world();
    refusing(w, 1);
    await startRefused(w);
    await w.files.port.admitFirstTurn?.(ID, TASK);
    await w.files.port.settleFirstTurn?.(ID, TASK);

    expect((await resume(w)).ok).toBe(true);

    expect(typed(w)).not.toContain(first(w));
  });
});
