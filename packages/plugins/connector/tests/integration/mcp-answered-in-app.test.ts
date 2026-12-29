import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon, SEEDED_FERRET } from '../support/daemon.ts';
import { listeningAt, type SignedIn, signIn } from '../support/mcp-client.ts';
import { agendaItem } from '../support/mcp-fixtures.ts';
import { PAST_THE_LOOK, type PastTheLook } from '../support/past-the-look-preload.ts';

/**
 * WHAT IS ANSWERED ONLY IN THE APP STAYS SO, on a real daemon with every real plugin and a real grant: the MCP server answers and puts off what
 * a ferret asks for itself, and nothing else. Each case twice: through the tools as they are, and past the connector's own look, so that what
 * refuses is the daemon's route alone.
 */
const IN_APP = 'Answer this one in the Ferretry app.';

let daemon: RealDaemon;
let mcp: SignedIn;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    {},
    { workOn: true, preload: join(import.meta.dir, '../support/past-the-look-preload.ts') },
  );
  mcp = await signIn(daemon, await listeningAt(daemon));
}, 240_000);
afterAll(async () => {
  await daemon?.dispose();
});

const asFerret = () => ({
  authorization: `Bearer ${daemon.ferretToken}`,
  'x-fy-request-id': crypto.randomUUID(),
});
let made = 0;
const NAMES = [
  'Lamp colour',
  'Bench height',
  'Gate hinge',
  'Roof slate',
  'Well depth',
  'Fence post',
  'Barn door',
  'Pond edge',
  'Mill wheel',
  'Hedge line',
  'Kiln brick',
  'Boat rope',
];
/** What a real ferret posts, over the real route. */
const posted = async (path: string, body: object): Promise<string> => {
  const sent = await daemon.call('POST', path, body, asFerret());
  expect(sent.status, sent.text).toBe(200);
  return (JSON.parse(sent.text) as { id: string }).id;
};
/** A choice it asks for itself. */
const raised = async (low: object = {}, after = 'I build it so.'): Promise<string> => {
  const title = NAMES[made++] ?? '';
  return await posted('/v1/agendas', {
    item: itemFile({
      type: 'choice',
      newTopic: title,
      title,
      about: `The ${title.toLowerCase()} is open.`,
      context: `Nobody chose the ${title.toLowerCase()} yet, and the work on it starts on Friday. Both ways fit the plan.`,
      where: 'Two ways are left.',
      need: `Which ${title.toLowerCase()}?`,
      tabs: 'not-needed',
      options: [{ label: 'Low', ...low }, { label: 'High' }],
      recommended: 'Low',
      why: 'It is the calm one.',
      after,
    }),
  });
};
/** A Request it makes: other work waits for the yes. */
const requested = async (title: string): Promise<string> => {
  const topic = await posted('/v1/topics', { topic: { title, premise: `The ${title.toLowerCase()} work.`, tabs: [] } });
  const action = {
    type: 'choice',
    options: [
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' },
    ],
    recommended: 'high',
    why: 'It is the calm one.',
  };
  return await posted('/v1/agendas', {
    agenda: {
      title: `${title} yes`,
      topic,
      premise: `The ${title.toLowerCase()} waits.`,
      whereWeAre: 'Two ways are left.',
      rounds: [{ action, after: 'I build it so.' }],
    },
    request: {
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      default: 'park',
      problemKey: `yes-${title.toLowerCase()}`,
      yes: ['low'],
    },
  });
};
/** What is stored of an item becomes what a part of the program would have stored: known by who raised it and its key, never by its words. */
const store = (id: string, sql: string, ...values: string[]): void => {
  const db = new Database(join(daemon.home, 'state/asks/asks.sqlite'));
  try {
    db.run('PRAGMA busy_timeout = 5000');
    expect(db.run(sql, [...values, Number(id.slice(1))]).changes).toBe(1);
  } finally {
    db.close();
  }
};
const part = async (raiser: string, key: string): Promise<string> => {
  const id = await raised();
  store(id, "UPDATE asks SET raised_by = 'daemon', raiser = ?, raise_key = ? WHERE id = ?", raiser, `${key}${id}`);
  return id;
};
/** The item as the owner reads it at the machine. */
const read = async (id: string) =>
  JSON.parse((await daemon.call('GET', `/v1/agendas/${id}`)).text) as PastTheLook['whole'] & { waiting: string };

const pastTheLook = async (id: string, run: () => Promise<void>): Promise<void> => {
  const item = agendaItem({ id, subject: 'Listed', why: 'Listed', raisedBySession: SEEDED_FERRET });
  const look: PastTheLook = { sessionId: SEEDED_FERRET, item, whole: { ...(await read(id)), answeredInChat: true } };
  const file = join(daemon.home, PAST_THE_LOOK);
  await writeFile(file, JSON.stringify(look));
  try {
    await run();
  } finally {
    await rm(file);
  }
};
const answer = async (id: string) => await mcp.call('answer_attention', { item: id, answer: 'Low' });
const snooze = async (id: string) => await mcp.call('snooze_attention', { item: id, duration: '2h' });

const ONLY_IN_APP = [
  ['a Request', () => requested('Harbour'), IN_APP],
  ['the yes to a design', () => part('board', 'board.design:'), IN_APP],
  ['a merge', () => part('git-accounts', 'merge-press:'), IN_APP],
  ['a held setting', () => part('kernel', 'config-held:'), 'There is no open item'],
  ['an item of the program', () => part('pulls', 'other:'), IN_APP],
] as const;

describe('over the MCP server', () => {
  test.each(ONLY_IN_APP)(
    '%s takes no answer and no snooze: not from the tools, and not from the daemon past them',
    async (_name, raise, said) => {
      const id = await raise();
      const before = await read(id);
      expect(before).toMatchObject({ state: 'open', waiting: 'owner' });
      for (const act of [answer, snooze]) {
        const refused = await act(id);
        expect(refused.isError, refused.text).toBe(true);
        expect(refused.text).toStartWith(said);
      }
      await pastTheLook(id, async () => {
        expect(await answer(id)).toEqual({ text: IN_APP, isError: true });
        expect(await snooze(id)).toEqual({ text: IN_APP, isError: true });
      });
      expect(await read(id)).toEqual(before);
    },
    60_000,
  );

  test('the merge, push, GitHub-command and tool questions are listed, as before they were Requests; a held setting is not', async () => {
    const merge = await part('git-accounts', 'merge-press:');
    const gh = await part('git-accounts', 'gh-ask:');
    const tool = await part('tools', 'tools.need:');
    const held = await part('kernel', 'config-held:');
    const listed = (await mcp.call('list_attention')).text;
    for (const id of [merge, gh, tool]) expect(listed).toContain(`^${id} — `);
    expect(listed).not.toContain(`^${held} — `);
    for (const id of [merge, gh, tool]) {
      const read = await mcp.call('get_attention', { item: id });
      expect(read.text, id).toContain(IN_APP);
    }
    expect((await mcp.call('get_attention', { item: held })).text).toContain('There is no open item');
  }, 60_000);

  test('of a Request a ferret made Claude reads the title and the sentence, and no other word of it', async () => {
    const id = await requested('Orchard');
    const line = `^${id} — from `;
    const listed = (await mcp.call('list_attention')).text.split('\n').filter(each => each.startsWith(line));
    expect(listed).toHaveLength(1);
    expect(listed[0]).toEndWith(` — Orchard yes — ${IN_APP}`);
    const read = await mcp.call('get_attention', { item: id });
    expect(read.isError, read.text).toBe(false);
    expect(read.text.split('\n')).toEqual([
      expect.stringMatching(new RegExp(`^\\^${id} — Orchard yes — from \\S+$`, 'u')),
      IN_APP,
    ]);
  }, 60_000);

  test('what a ferret asks for itself takes both, by the tools and past them', async () => {
    const [first, second] = [await raised(), await raised()];
    expect((await snooze(first)).isError).toBe(false);
    expect(await read(first)).toMatchObject({ state: 'open', waiting: 'snoozed' });
    await pastTheLook(second, async () => {
      expect((await answer(second)).isError).toBe(false);
    });
    expect(await read(second)).toMatchObject({ state: 'answered', closedAs: 'answered' });
  }, 60_000);

  test.each([
    ['its detail', { detail: 'Deletes the old plan for good.' }, undefined, 'Deletes the old plan for good.'],
    ['what happens after', {}, 'On a yes I delete the old plan for good.', 'On a yes I delete the old plan for good.'],
  ] as const)(
    'a consequence in %s is not answered from the list: its whole read gives the mark it needs',
    async (_name, low, after, said) => {
      const id = await raised(low, after);
      const line = (await mcp.call('list_attention')).text.split('\n').find(each => each.startsWith(`^${id} — `)) ?? '';
      expect(line).toEndWith('Read it whole first: an answer has a consequence.');
      const before = await read(id);
      for (const guess of [{}, { version: 1 }, { mark: `${id}.v1` }])
        expect(await mcp.call('answer_attention', { item: id, answer: 'Low', ...guess })).toEqual({
          text: 'Read it whole first: an answer has a consequence.',
          isError: true,
        });
      expect(await read(id)).toEqual(before);
      const whole = (await mcp.call('get_attention', { item: id })).text;
      expect(whole).toContain(said);
      const mark = /Give this mark with it: ([0-9a-f]{12})$/mu.exec(whole)?.[1];
      const taken = await mcp.call('answer_attention', { item: id, answer: 'Low', mark });
      expect(taken.isError, taken.text).toBe(false);
      expect(taken.text).toEndWith(`: Low — ${said}`);
      expect(await read(id)).toMatchObject({ state: 'answered', closedAs: 'answered' });
    },
    60_000,
  );
});
