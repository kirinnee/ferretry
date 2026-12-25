/**
 * THE AUTOMATIC RESUME AND WHAT A PERSON DOES IN THE FIRST MOMENT: the resume waits for the publish after start alone, goes on when it
 * fails or never ends, and what a person does while the read is out is published when it answers. The world is in
 * `support/boot-publish-world.ts`.
 */
import { expect, setDefaultTimeout, test } from 'bun:test';

import { PUBLISHED, catalogs, computer, usedComputer, endWorldsAfterEach } from '../support/boot-publish-world.ts';

setDefaultTimeout(60_000);
endWorldsAfterEach();

test('an automatic resume waits for the publish after start alone: no time passes, and the published catalog is not read', async () => {
  const it = await usedComputer();
  await it.restart();
  let over = false;
  const resumed = it.resume('my-own').finally(() => {
    over = true;
  });
  // Whole starts asked after it have ended: it is the publish it waits for, not a slow disk.
  for (let asked = 0; asked < 3; asked += 1) expect((await it.start('my-own')).refused).toBeUndefined();
  expect(over).toBe(false);

  await it.begin();

  expect((await resumed).env).toMatchObject(PUBLISHED);
});

test('the publish after start fails: an automatic resume goes on, on the rows that are there', async () => {
  const it = await usedComputer();
  await it.restart();
  it.publishing.ends = 'failed';

  const resumed = it.resume('my-own');
  await it.begin();

  expect((await resumed).env).toMatchObject(PUBLISHED);
});

test('the publish after start never ends: an automatic resume goes on 3 seconds after start, on the rows that are there', async () => {
  const it = await usedComputer();
  await it.restart();
  it.publishing.ends = 'never';
  let over = false;
  const resumed = it.resume('my-own').finally(() => {
    over = true;
  });

  await it.begin();
  await it.pass(2_999);
  for (let asked = 0; asked < 3; asked += 1) expect((await it.start('my-own')).refused).toBeUndefined();
  expect(over).toBe(false);
  await it.pass(1);

  expect((await resumed).env).toMatchObject(PUBLISHED);
});

const SECOND = {
  kind: 'runtime.put',
  name: 'my-second',
  credential: 'own',
  profile: 'mine',
  create: true,
  addAnother: true,
};

/** What a person does and waits for, each while `my-second` has no row yet: the last two find it in the owner's files. */
const ACTS = {
  // Its rows are the ones the person was shown before their Apply, made of what was known then.
  'a runtime they add': {
    act: async it => await it.apply(await it.propose(SECOND)),
    slots: ['glm-5.4', 'glm-5.4', 'glm-5.4'],
  },
  'a login they rename': {
    act: async it => {
      it.config.runtimes['my-second'] = { login: 'own', profile: 'mine' };
      await it.apply(await it.propose({ kind: 'credential.label', id: 'glm', label: 'Mine' }));
    },
    slots: ['glm-5.3', 'glm-5.3', 'glm-5.4'],
  },
  'a tool they install': {
    act: async it => {
      it.config.runtimes['my-second'] = { login: 'own', profile: 'mine' };
      await it.installTool();
    },
    slots: ['glm-5.3', 'glm-5.3', 'glm-5.4'],
  },
} satisfies Record<string, { act(it: Awaited<ReturnType<typeof computer>>): Promise<void>; slots: string[] }>;

test.each(Object.entries(ACTS))(
  'what a person does in the first moment is published when it answers, and the good rows are there after the end: %s',
  async (_what, { act, slots }) => {
    const it = await usedComputer();
    await it.restart();
    await it.begin();

    await act(it);
    expect(await it.slots()).toEqual(slots);
    expect((await it.start('my-second')).refused).toBeUndefined();

    await it.publishedRead();
    expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3', 'glm-5.3']);
    for (const runtime of ['glm', 'my-own', 'my-second'])
      expect((await it.start(runtime)).env).toMatchObject(PUBLISHED);
  },
);

test('a change seen in the first moment and applied after its end: the edited file is published right after it, with the good rows', async () => {
  const it = await usedComputer();
  await it.restart();
  await it.begin();
  const change = await it.propose(SECOND);

  await it.publishedRead();
  await it.apply(change);
  await it.quiet();

  expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3', 'glm-5.3']);
});

test('the read ends after the 3 seconds: the built-in models are put right the moment it has', async () => {
  const it = await usedComputer();
  await it.restart();
  await it.begin();
  await it.pass(3_000);
  expect(await it.slots()).toEqual(['glm-5.4', 'glm-5.4']);

  await it.publishedRead();

  expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3']);
  expect((await it.start('glm')).env).toMatchObject(PUBLISHED);
  expect((await it.start('my-own')).env).toMatchObject(PUBLISHED);
});

test('no network, or a read that hangs: what was edited while the daemon was stopped is published at once, and the last models stand 3 seconds', async () => {
  const it = await usedComputer();
  const triggers = async () => (await it.rows()).flatMap(row => (row.compactAt === undefined ? [] : [row.compactAt]));
  it.config.runtimes['my-own'] = { login: 'own', profile: 'mine', compactAt: 120_000 };
  await it.restart();

  await it.begin();
  await it.pass(2_999);
  expect(await triggers()).toEqual([120_000]);
  expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3']);
  await it.pass(1);
  expect(await it.slots()).toEqual(['glm-5.4', 'glm-5.4']);

  // The read ends at last.
  await it.publishedRead();
  expect((await it.start('my-own')).env).toMatchObject(PUBLISHED);
});

test.each(['builtIn', 'none'] as const)(
  'a home with no manifest has no rows to lose: published in the first moment (catalogs: %s)',
  async catalogs => {
    const it = await computer();
    await it.restart(catalogs);

    await it.begin();
    expect(await it.rows()).toHaveLength(2);

    await it.publishedRead();
    expect(await it.slots()).toEqual(['glm-5.3', 'glm-5.3']);
  },
);

test('a damaged manifest does not wait: it is rebuilt in the first moment', async () => {
  const it = await usedComputer();
  await it.restart();
  await it.damage();

  await it.begin();

  expect(await it.rows()).toHaveLength(2);
  expect((await it.start('glm')).refused).toBeUndefined();
});
