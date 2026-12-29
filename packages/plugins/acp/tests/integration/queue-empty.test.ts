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

test('a queued message asks its last step first, at work and at rest, and one that is refused is not queued', async () => {
  const w = await world();
  let handle: Awaited<ReturnType<typeof w.runner.start>> | undefined;
  try {
    handle = await w.runner.start(
      await w.spec({ prompts: [[{ wait: 100 }, { end: 'end_turn' }], [{ end: 'end_turn' }], [{ end: 'end_turn' }]] }),
    );
    if (!handle.ok) throw new Error('the invented ACP agent did not start');
    const id = handle.value.handle;
    let asked = 0;
    const refused = async () => {
      asked += 1;
      throw new Error('not any more');
    };
    const allowed = async () => {
      asked += 1;
    };
    await expect(w.runner.queue(id, 'Never said.', FERRET, { beforeWrite: refused })).rejects.toThrow('not any more');
    expect(await w.runner.queue(id, 'Invented first words.', FERRET, { beforeWrite: allowed })).toBe('left');
    await expect(w.runner.queue(id, 'Never said.', FERRET, { beforeWrite: refused })).rejects.toThrow('not any more');
    expect(await w.runner.queue(id, 'Invented second words.', FERRET, { beforeWrite: allowed })).toBe('held');
    expect(asked).toBe(4);
    const users = async () => (await w.records()).filter(record => record.kind === 'user');
    await until(async () => (await users()).length === 2 && (await w.runner.observe(id, FERRET))?.promptReady === true);
    expect(JSON.stringify(await users())).not.toContain('Never said');
  } finally {
    if (handle?.ok === true) await w.runner.stop(handle.value.handle, 'now', FERRET);
    await w.done();
  }
});
