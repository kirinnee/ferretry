/**
 * THE FIRST MOMENT AFTER A START: a ferret started at once asks for the models its login has; the published catalog that says what
 * the rows already say writes nothing; what asks for a publish by itself leaves the models of the last rows; and a model the release
 * does not know, or that left the model server, or a start beside a publish, keeps its row whole. The world is in
 * `support/boot-publish-world.ts`.
 */
import { expect, setDefaultTimeout, test } from 'bun:test';

import { type computer, endWorldsAfterEach, PUBLISHED, usedComputer } from '../support/boot-publish-world.ts';

setDefaultTimeout(60_000);
endWorldsAfterEach();

test('started again, and a ferret at once: it asks for the models its login has', async () => {
  const it = await usedComputer();
  const rows = await it.manifest();
  expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3']);
  await it.restart();
  // It waits for nothing the daemon does after its start.
  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);

  await it.begin();

  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
  expect((await it.start('my-own')).env).toMatchObject(PUBLISHED);
  expect(await it.manifest()).toBe(rows);
});

test('the published catalog says what the rows already say: no wrapper and no manifest is written, at once or later', async () => {
  const it = await usedComputer();
  const files = await it.files();
  await it.restart();

  await it.begin();
  await it.publishedRead();
  await it.pass(3_000);

  expect(files).toHaveLength(3);
  expect(await it.files()).toEqual(files);
});

/** What asks for a publish by itself. The last two ask only for a runtime that has no row. */
const ASKERS = {
  "a login's own model list": it => it.modelListRead(),
  'a login that moved': it => it.loginMoved(),
  'a login its budget holds': it => it.budgetHeld(),
  'an edited file': it => it.editRuntimes(),
  '"Check again"': it => it.checkAgain(),
  'the launch gate': async it => expect((await it.start('my-second')).refused).toContain('my-second was not started'),
} satisfies Record<string, (it: Awaited<ReturnType<typeof computer>>) => unknown>;

test.each(Object.entries(ASKERS))(
  'in the first moment a publish leaves the models of the last rows: %s',
  async (who, ask) => {
    const it = await usedComputer();
    const files = await it.files();
    const second = ['"Check again"', 'the launch gate'].includes(who);
    await it.restart();
    await it.begin();
    if (second) it.config.runtimes['my-second'] = { login: 'own', profile: 'mine' };

    await ask(it);
    await it.quiet();

    // A runtime with no row has no models of its own yet: it gets the release's, as at any time.
    if (second) expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3', 'glm-5.4']);
    else expect(await it.files()).toEqual(files);
    expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
    await it.publishedRead();
    expect(await it.slots()).toEqual(second ? ['glm-5.3', 'glm-5.3', 'glm-5.3'] : ['glm-5.3', 'glm-5.3']);
  },
);

test('a release that does not know the model a login runs on does not take its runtime away', async () => {
  const it = await usedComputer();
  await it.restart('unaware');
  const offered = async () => ({
    rows: (await it.rows()).map(row => row.available),
    wrapperRefuses: (await it.wrapper('glm')).includes('no longer offered'),
  });

  await it.begin();
  expect(await offered()).toEqual({ rows: [true, true], wrapperRefuses: false });
  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);

  await it.publishedRead();
  await it.pass(3_000);
  expect(await offered()).toEqual({ rows: [true, true], wrapperRefuses: false });
  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
});

test('a model that left the model server on this computer is gone at once, also in the first moment', async () => {
  const it = await usedComputer(used => used.setLogins({ glm: 'glm', own: 'glm', here: 'local' }));
  const refusal = async () => ({
    row: (await it.rows()).find(row => row.displayName === 'here')?.available,
    wrapperRefuses: (await it.wrapper('here')).includes('here-1 is no longer offered'),
  });
  expect((await it.start('here')).env).toMatchObject({ ANTHROPIC_MODEL: 'here-1' });
  await it.restart();
  await it.begin();
  expect(await refusal()).toEqual({ row: true, wrapperRefuses: false });

  await it.installedNow('here-2');

  expect(await refusal()).toEqual({ row: false, wrapperRefuses: true });
});

test('a start beside a publish has one row whole, the old one or the new one', async () => {
  const it = await usedComputer();
  await it.restart();
  await it.begin();
  const old = (await it.start('my-own')).env;

  // Allowed on the old row, and the new one is published before it is launched.
  const across = await it.start('my-own', async () => await it.pass(3_000));
  const fresh = (await it.start('my-own')).env;
  expect(fresh).toMatchObject({ ANTHROPIC_MODEL: 'glm-5.4', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.4' });
  expect(across.env).toEqual(old);

  // Starts all along a publish back to the published models.
  let over = false;
  const publish = it.publishedRead().finally(() => {
    over = true;
  });
  const seen: (typeof old)[] = [];
  while (!over) seen.push((await it.start('my-own')).env);
  await publish;
  for (const env of seen) expect([old, fresh]).toContainEqual(env);
  expect((await it.start('my-own')).env).toEqual(old);
});
