import { expect, test } from 'bun:test';
import { StopGuardDeclined } from '@ferretry/core-ferrets/contract';
import { FERRET, world } from '../support/world.ts';

test('a stop whose last look says no ends nothing, and one that says yes ends the agent', async () => {
  const w = await world();
  try {
    const started = await w.runner.start(await w.spec({ prompts: [[]] }));
    if (!started.ok) throw new Error('the invented ACP agent did not start');
    const id = started.value.handle;

    await expect(w.runner.stop(id, 'now', FERRET, { beforeKill: async () => false })).rejects.toBeInstanceOf(
      StopGuardDeclined,
    );
    await expect(
      w.runner.stop(id, 'now', FERRET, {
        beforeKill: async () => {
          throw new Error('could not look');
        },
      }),
    ).rejects.toBeInstanceOf(StopGuardDeclined);
    expect(await w.runner.alive(id, FERRET)).toBe(true);

    await w.runner.stop(id, 'now', FERRET, { beforeKill: async () => true });
    expect(await w.runner.alive(id, FERRET)).toBe(false);
  } finally {
    await w.done();
  }
});
