/**
 * EVERY REQUEST OF A FERRET CAN STAND ON ITS ITEM, on the real daemon with the real `fy`: a setting it asked for, a change of its own that is held, and a watch
 * that waits for a yes are each a Request (in the list of them, in the chat of the ferret), and each goes onto an item of that ferret with `from-request`.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

setDefaultTimeout(120_000);

let daemon: RealDaemon;
let dir: string;
const topics = { lead: '', other: '' };
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fy-request-item-'));
  daemon = await bootRealDaemon(
    [
      { id: 'lead', mode: 'auto' },
      { id: 'helper', mode: 'auto', parent: 'lead' },
      { id: 'other', mode: 'auto' },
    ],
    {
      'config/limits.yaml': 'enabled: true\nagentControl:\n  ferretrySettings: true\n',
      'config/claude-code/settings/base.yaml': 'settings:\n  model: opus\n',
    },
    { workOn: true },
  );
  // The board of work outside any project is off on a new machine: the owner switches it on.
  const on = await daemon.fy('owner', ['board', 'on', '--project', 'Unfiled']);
  expect(on.code, on.err).toBe(0);
  for (const [ferret, title] of [
    ['lead', 'The garden page'],
    ['other', 'The boat house'],
  ] as const) {
    const page = join(dir, `${ferret}.yaml`);
    await writeFile(page, `title: ${title}\npremise: Everybody can read about it.\ntabs: []\n`);
    const made = await daemon.fy(ferret, ['topic', 'new', '--file', page]);
    topics[ferret] = /#(T\d+)/u.exec(made.out)?.[1] ?? '';
    expect(topics[ferret], made.err + made.out).not.toBe('');
  }
  // The machine asks about what a ferret wrote once that ferret was quiet for 20 seconds: written now, asked about while the other rows run.
  const wrote = await daemon.call(
    'POST',
    '/v1/agent/config',
    {
      tool: 'config.write',
      path: 'claude-code/settings/base.yaml',
      text: 'settings:\n  model: opus\n  env:\n    PKG: made-up-package\n',
    },
    as('other'),
  );
  expect(wrote.status, wrote.text).toBe(200);
});
afterAll(async () => {
  await daemon?.dispose();
  await rm(dir, { recursive: true, force: true });
});

const as = (ferret: string) => ({ authorization: `Bearer ${daemon.tokenOf(ferret)}` });
const read = async <T>(path: string): Promise<T> => JSON.parse((await daemon.call('GET', path)).text) as T;
interface Shown {
  readonly id: string;
  readonly state: string;
  readonly ended?: { readonly said: string };
}
/** The Requests in the chat of a ferret. */
const inChat = async (ferret: string): Promise<readonly Shown[]> =>
  (await read<{ requests: Shown[] }>(`/v1/ferrets/${ferret}/requests`)).requests;
/** The owner's list of Requests: the numbers that wait. */
const listed = async (): Promise<readonly string[]> =>
  (await read<{ open: { id: string }[] }>('/v1/requests/rows')).open.map(row => row.id);
/** Writes an item that shows a Request, by the ferret's own `fy`. */
const show = async (ferret: 'lead' | 'other', title: string, request: string) => {
  const path = join(dir, `${crypto.randomUUID()}.yaml`);
  await writeFile(
    path,
    `topic: ${topics[ferret]}
title: ${title}
type: got-it
overview:
  - {label: You wanted, text: "The garden page for everybody."}
now: |
  One thing of the machine must change for it.

  Say yes or no to it below.
tabs:
  - {id: yes, from-request: ${request}}
after: Then I go on with the page.
`,
  );
  // The items of these rows read alike, and each is another question.
  const ran = await daemon.fy(ferret, ['agenda', 'add', '--file', path, '--new', '--reason', `This one is about: ${title}`]);
  return { ...ran, item: /item (A\d+) created/u.exec(ran.out)?.[1] };
};
const requestsOn = async (item: string | undefined): Promise<readonly Shown[]> =>
  (await read<{ requests?: Shown[] }>(`/v1/agendas/${item ?? ''}`)).requests ?? [];
const until = async <T>(what: string, look: () => Promise<T | undefined>): Promise<T> => {
  for (let tries = 0; tries < 120; tries += 1) {
    const found = await look();
    if (found !== undefined) return found;
    await Bun.sleep(250);
  }
  const open = JSON.stringify((JSON.parse((await daemon.call('GET', '/v1/agenda/asks?state=open')).text) as { rows: { id: string; title: string }[] }).rows.map(r => [r.id, r.title, (r as never as {raiser:string}).raiser])) + (await daemon.fy('owner', ['watch','show','F1'])).out + (await daemon.fy('owner', ['watch','show','F1','--json'])).out;
  throw new Error(`never came: ${what}; open: ${open}; ${await daemon.warnings()}`);
};
const askSetting = async (ferret: string, hours: number): Promise<string> => {
  const said = await daemon.call(
    'POST',
    '/v1/agent/tools',
    {
      tool: 'config_ask',
      input: {
        changes: [{ path: 'agenda.yaml', key: ['deadlineWarnHours'], value: hours }],
        why: 'You asked to be told earlier',
      },
    },
    as(ferret),
  );
  expect(said.status, said.text).toBe(200);
  expect(said.text).toContain('Asked the owner');
  return await until('the Request of the setting', async () => (await inChat(ferret)).find(r => r.state === 'open')?.id);
};
const answer = async (request: string, say: 'yes' | 'no'): Promise<void> => {
  const { asks } = await read<{ asks: { id: string; etag: string; ask?: string }[] }>('/v1/config/asks');
  const one = asks.find(each => each.ask === request);
  const said = await daemon.call('POST', '/v1/config/asks/answer', { id: one?.id, etag: one?.etag, answer: say });
  expect(said.status, said.text).toBe(200);
};

describe('a Request stands on the item of the ferret that waits for it', () => {
  test('a setting the ferret asked for, by its number; one yes and the item says so', async () => {
    const asked = await askSetting('lead', 5);
    expect(await listed()).toContain(asked);
    const made = await show('lead', 'Tell you earlier about a deadline', asked);
    expect(made.code, made.err).toBe(0);
    expect(await requestsOn(made.item)).toEqual([{ id: asked, state: 'open' }]);
    await answer(asked, 'yes');
    expect((await requestsOn(made.item))[0]).toMatchObject({ id: asked, state: 'ended', ended: { said: 'yes' } });
  });

  test('`waiting` finds the only one that waits', async () => {
    const asked = await askSetting('lead', 9);
    const made = await show('lead', 'One more about deadlines', 'waiting');
    expect(made.code, made.err).toBe(0);
    expect(await requestsOn(made.item)).toEqual([{ id: asked, state: 'open' }]);
    await answer(asked, 'yes');
  });

  // Last: a no closes the setting to every ferret for a day.
  test('a setting of a helper on the item of its lead; never on the item of a ferret that did not start it', async () => {
    const asked = await askSetting('helper', 7);
    const other = await show('other', 'A setting of somebody else', asked);
    expect(other.code).not.toBe(0);
    expect(other.err).toContain('is no Request of yours');
    const made = await show('lead', 'My helper needs a setting', asked);
    expect(made.code, made.err).toBe(0);
    expect(await requestsOn(made.item)).toEqual([{ id: asked, state: 'open' }]);
    await answer(asked, 'no');
    expect((await requestsOn(made.item))[0]).toMatchObject({ state: 'ended', ended: { said: 'no' } });
  });
});

describe('a watch that waits for a yes is a Request', () => {
  test('it is in the list of them and in the chat of its ferret, and stands on its item', async () => {
    const task = await daemon.fy('lead', [
      'task',
      'triage',
      '--new',
      '--kind',
      'watch',
      '--size',
      'tiny',
      '--risk',
      'low',
      '--title',
      'Watch the shed',
      '--ask',
      'Tell me when the shed is dry.',
      '--topic',
      topics.lead,
    ]);
    const id = /\b(F\d+)\b/u.exec(task.out)?.[1] ?? '';
    expect(id, task.err + task.out).not.toBe('');
    /** Starts the watch with this command, and gives the number of the question that is asked about it. */
    const start = async (command: string, before?: string): Promise<string> => {
      const started = await daemon.fy('lead', [
        ...['watch', 'start', id, '--probe', 'command', '--target', command],
        ...['--every', '600', '--rule', 'exit-nonzero', '--wake', 'lead'],
      ]);
      expect(started.code, started.err).toBe(0);
      expect(started.out).toContain('WAITING FOR THE OWNER');
      return await until(`the question of the watch ${command}`, async () => {
        const { rows } = await read<{ rows: { id: string; title: string }[] }>('/v1/agenda/asks?in=me&state=open');
        const waits = rows.filter(row => row.title.includes('Watch the shed'));
        return waits.length === 1 && waits[0]?.id !== before ? waits[0]?.id : undefined;
      });
    };
    const first = await start('true');
    // Another command is another question: the first one is over, and a yes to it can start nothing.
    const stopped = await daemon.fy('lead', ['watch', 'stop', id]);
    expect(stopped.code, stopped.err).toBe(0);
    const asked = await start('test -d .', first);
    expect((await inChat('lead')).find(each => each.id === first)).toMatchObject({
      state: 'ended',
      ended: { said: 'other' },
    });
    expect({
      list: (await listed()).includes(asked),
      chat: (await inChat('lead')).some(each => each.id === asked),
      other: (await inChat('other')).some(each => each.id === asked),
    }).toEqual({ list: true, chat: true, other: false });
    const made = await show('lead', 'I look at the shed for you', asked);
    expect(made.code, made.err).toBe(0);
    expect(await requestsOn(made.item)).toEqual([{ id: asked, state: 'open' }]);
    const { digest } = JSON.parse((await daemon.fy('owner', ['watch', 'show', id, '--json'])).out) as { digest: string };
    const yes = await daemon.call(
      'POST',
      `/v1/watches/${id}/approve`,
      { digest },
      { 'x-fy-request-id': crypto.randomUUID() },
    );
    expect(yes.status, yes.text).toBe(200);
    const over = await until('the end on the item', async () =>
      (await requestsOn(made.item)).find(each => each.state === 'ended'),
    );
    expect(over).toMatchObject({ id: asked, ended: { said: 'yes' } });
  });
});

describe('a change the machine holds is a Request', () => {
  test('a change the ferret wrote itself, which is held for the owner', async () => {
    const asked = await until('the Request of the held change', async () => {
      const { pending } = await read<{ pending: { ask?: string }[] }>('/v1/config/status');
      return pending.find(each => each.ask !== undefined)?.ask;
    });
    expect((await inChat('other')).find(each => each.id === asked)).toMatchObject({ state: 'open' });
    const made = await show('other', 'A package for the boat house', asked);
    expect(made.code, made.err).toBe(0);
    expect(await requestsOn(made.item)).toEqual([{ id: asked, state: 'open' }]);
  });
});
