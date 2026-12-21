import { expect, test } from 'bun:test';
import { FERRET, until, world } from '../support/world.ts';

test('ACP answers from its live queue and becomes empty after queued prompts finish', async () => {
  const w = await world();
  let handle: Awaited<ReturnType<typeof w.runner.start>> | undefined;
  try {
    handle = await w.runner.start(
      await w.spec({ prompts: [[{ wait: 100 }, { end: 'end_turn' }], [{ end: 'end_turn' }]] }),
    );
    if (!handle.ok) throw new Error('the invented ACP agent did not start');
    const id = handle.value.handle;
    expect((await w.runner.observe(id, FERRET))?.queueEmpty).toBe(true);
    await w.runner.deliver(id, { text: 'Invented first words.' }, FERRET);
    await w.runner.queue(id, 'Invented queued words.', FERRET);
    expect((await w.runner.observe(id, FERRET))?.queueEmpty).toBe(false);
    await until(
      async () =>
        (await w.records()).filter(record => record.kind === 'user').length === 2 &&
        (await w.runner.observe(id, FERRET))?.promptReady === true,
    );
    expect((await w.runner.observe(id, FERRET))?.queueEmpty).toBe(true);
  } finally {
    if (handle?.ok === true) await w.runner.stop(handle.value.handle, 'now', FERRET);
    await w.done();
  }
});
