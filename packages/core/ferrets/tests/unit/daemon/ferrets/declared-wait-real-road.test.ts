import { expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { parseSessionId } from '../../../../daemon/lib/session-id.ts';
import type { RunnerHandle } from '../../../../contract/index.ts';
import { WAIT_CLEARED_BY } from '../../../../daemon/lib/session/signal/wait-clearing.ts';
import { liveSession } from '../../../support/daemon/live-session.ts';

/**
 * The silent return's question for a ferret with a DECLARED WAIT, over the real road: the wait is declared (the registry holds it
 * and the journal gets its `session.waiting` line, as the signal writes them), the ferret is found dead and settled (which takes
 * the wait out of the registry, as the daemon does for a stopped ferret), and only THEN the Warden asks whether its turn was
 * finished. The journal is the only witness left, and it must still say "not finished".
 */

const settledWithWait = async (declare: boolean, clearedBy?: 'clock' | 'ferret') => {
  const world = await liveSession();
  // The daemon's own wiring of two ports: history goes to the session journal, a stopped ferret holds no declared wait.
  world.ports.history = async (ferret, type, data) => {
    await world.storage.appendHistory(parseSessionId(ferret), type, data as never);
  };
  world.ports.endWait = async ferret => world.registry.putWaiting(ferret, undefined);
  await world.start();
  const handle = world.registry.get(world.id)?.handle as RunnerHandle | undefined;
  if (handle === undefined) throw new Error('the started ferret has no handle');
  if (declare) {
    const since = new Date(Date.now() - 60_000).toISOString() as Instant;
    const until = new Date(Date.now() + 4 * 3_600_000).toISOString() as Instant;
    world.registry.putWaiting(world.id, { since, until });
    await world.ports.history?.(world.id, 'session.waiting', { reason: 'a long test run' });
  }
  if (clearedBy !== undefined)
    await world.ports.history?.(world.id, 'session.waiting_cleared', {
      reason: clearedBy === 'clock' ? 'declared wait elapsed (4 h)' : 'signalled working',
      ...(clearedBy === 'clock' ? { by: WAIT_CLEARED_BY } : {}),
    });
  await world.runner.stop(handle, 'now', world.id);
  const settled = await world.service.settleGone(
    world.id,
    handle,
    { from: 'awaiting_user', reason: 'terminal gone' },
    async () => true,
  );
  return { world, settled };
};

test('a ferret with a declared wait, found dead and settled, is still not finished: the journal says it was waiting', async () => {
  const { world, settled } = await settledWithWait(true);
  try {
    expect(settled).toBe(true);
    // settling has taken the wait out of the registry: the registry is no witness any more
    expect(world.registry.waitingOf(world.id)).toBeUndefined();
    // the journal still says the turn ended at its prompt, so only the journal's wait line keeps today's text
    expect(await world.files.port.exitedFrom?.(world.id)).toBe('awaiting_user');
    expect(await ferretsPort(world.service, 'warden').endedBetweenTurns!(world.id)).toBe(false);
  } finally {
    await world.close();
  }
});

test('a wait the clock ended while the machine was off (the wake went nowhere) is still owed: not finished', async () => {
  const { world, settled } = await settledWithWait(true, 'clock');
  try {
    expect(settled).toBe(true);
    expect(await ferretsPort(world.service, 'warden').endedBetweenTurns!(world.id)).toBe(false);
  } finally {
    await world.close();
  }
});

test('a wait the ferret itself ended (signalled working) before the cut is finished: silent', async () => {
  const { world, settled } = await settledWithWait(true, 'ferret');
  try {
    expect(settled).toBe(true);
    expect(await ferretsPort(world.service, 'warden').endedBetweenTurns!(world.id)).toBe(true);
  } finally {
    await world.close();
  }
});

test('the same ferret with no wait declared is finished: nothing else changed', async () => {
  const { world, settled } = await settledWithWait(false);
  try {
    expect(settled).toBe(true);
    expect(await ferretsPort(world.service, 'warden').endedBetweenTurns!(world.id)).toBe(true);
  } finally {
    await world.close();
  }
});

test('a wait that cannot be read from the journal is not finished', async () => {
  const { world } = await settledWithWait(false);
  try {
    Object.assign(world.files.port, {
      waitingAtEnd: async () => {
        throw new Error('the journal could not be read');
      },
    });
    expect(await ferretsPort(world.service, 'warden').endedBetweenTurns!(world.id)).toBe(false);
  } finally {
    await world.close();
  }
});
