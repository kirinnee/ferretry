import { describe, expect, test } from 'bun:test';
import type { HeldWork } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FerretChanged } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { fakeBoard } from '@ferretry/plugin-board/contract/testing';
import { MAP_STATE, type MapFile } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { mapCompactionPart } from '../../daemon/launch-parts.ts';
import { as, gateStanding } from '../support/callers.ts';

const ME = 'f-me' as FerretId;
const NOVA = 'f-nova' as FerretId;
/** The test clock stands at 1:00 AM in the reader's zone. */
const NOW = Date.parse('2026-11-06T09:00:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString() as Instant;

const HELD: HeldWork = {
  items: [
    { id: 'A7' as never, title: 'Which colour', state: 'open', waiting: 'owner', at: ago(4) },
    { id: 'A8' as never, title: 'Say the price', state: 'open', waiting: 'ferret', at: ago(1) },
    { id: 'A9' as never, title: 'Ship it', state: 'answered', waiting: 'ferret', at: ago(2) },
    { id: 'A10' as never, title: 'Later', state: 'open', waiting: 'snoozed', at: ago(3) },
  ],
  standing: [{ id: 'A3' as never, title: 'The same one', of: 'ada' }],
  topics: [
    { id: 'A4' as never, title: 'Money plan', updatedAt: ago(70), openItems: 0 },
    { id: 'A5' as never, title: 'Speed', updatedAt: ago(1), openItems: 2 },
  ],
};

const world = async (more: { held?: () => Promise<HeldWork>; off?: true; secrets?: readonly string[] } = {}) => {
  /** Stands for the part of Ferretry that says what became of a ferret. */
  let became: ((change: 'stopped' | 'removed') => void) | undefined;
  const teller = implementDaemon(
    definePlugin({
      id: 'ferrets',
      title: 'Ferrets',
      version: '5.0.0',
      api: 5,
      core: true,
      kinds: [],
      hooks: { offers: [{ hook: FerretChanged }] },
    }),
    {
      build: ({ hooks }) => {
        became = change => hooks.observe(FerretChanged, { ferret: ME, state: 'stopped', change });
        return {};
      },
    },
  );
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ME, name: 'wende', createdAt: ago(30) });
  ferrets.add({ id: NOVA, name: 'nova', title: 'walk the map', parent: ME, state: 'working', stateAt: ago(0.1) });
  ferrets.add({
    id: 'f-old' as FerretId,
    name: 'old',
    parent: ME,
    state: 'stopped',
    stateAt: ago(90),
    finishedAt: ago(90),
  });
  ferrets.add({
    id: 'f-done' as FerretId,
    name: 'done',
    parent: ME,
    state: 'stopped',
    stateAt: ago(3),
    finishedAt: ago(3),
  });
  ferrets.add({ id: 'f-lost' as FerretId, name: 'lost', parent: ME, state: 'stopped', stateAt: ago(80) });
  ferrets.add({ id: 'f-brin' as FerretId, name: 'brin' });
  ferrets.add({ id: 'f-gone' as FerretId, name: 'gone', state: 'stopped' });
  ferrets.setWorkBranch(ME, { state: 'branch', branch: 'feat/map' } as never);
  Object.assign(ferrets, {
    turns: async () => ({
      attachmentsFolder: async () => '/home/x/sessions/f-me/attachments',
      list: async () => [{ turn: 1 }, { turn: 12 }],
    }),
  });
  const board = fakeBoard();
  const made = await board.create('owner', {
    kind: 'feature',
    title: 'Cut unused tools',
    ask: { text: 'cut them', source: 'owner' },
    summary: '',
    premise: '',
    context: '',
    terms: [],
    brief: '',
    howToTest: '',
    parent: null,
    assignee: ME,
    dependsOn: [],
    files: [],
    docs: [],
    progress: { now: '', doneSoFar: '', next: '- restart, then measure\n- write it down' },
  });
  if (!made.ok) throw new Error('setup');
  const asks = Object.assign(new StubAsksV2Store().view('map'), {
    heldWork: more.held ?? (async () => HELD),
    rulesOf: async () => ({
      inForce: [{ id: 'R1', words: 'ask before you merge' }],
      waiting: [{ id: 'R2', words: 'no pictures' }],
    }),
  });
  const owedAsked: unknown[] = [];
  const host = await testHost({
    plugins: [daemon, teller],
    ...(more.secrets === undefined ? {} : { secrets: more.secrets }),
    gate: gateStanding,
    fakes: { asks, ferrets },
    uses:
      more.off === true
        ? {}
        : {
            board: Object.assign(board, { followed: async () => ['https://github.com/o/r/pull/9'] }),
            terminals: {
              runningJobs: async () => [{ id: 'j1', name: 'lists', startedAt: ago(1) }],
            } as never,
            pulls: {
              seenOfBranch: async () => [
                { url: 'https://github.com/o/r/pull/7', ci: 'passing', draft: false, seenAt: ago(0.5) },
              ],
            } as never,
            conversation: {
              owedReplies: async (_: unknown, done: unknown) => {
                owedAsked.push(done);
                return {
                  owed: [
                    {
                      from: 'f-brin',
                      name: 'brin',
                      letters: 2,
                      oldest: { kind: 'blocker', at: ago(2), words: 'which sha' },
                      newestAt: ago(1),
                    },
                    {
                      from: NOVA,
                      letters: 1,
                      oldest: { kind: 'question', at: ago(26), words: 'may I' },
                      newestAt: ago(26),
                      wroteAt: ago(25.9),
                    },
                    {
                      from: 'f-gone',
                      letters: 1,
                      oldest: { kind: 'action', at: ago(1), words: 'x' },
                      newestAt: ago(1),
                    },
                  ],
                  since: ago(50),
                };
              },
            } as never,
          },
  });
  const map = async (who = `ferret/${ME}`, ferret: string = ME) =>
    await host.request('GET', `/v1/map/${ferret}`, as(who));
  const text = async () => (await map()).json<{ parts: string[] }>().parts.join('\n');
  const write = async (method: 'PUT' | 'POST', path: string, body: object, who = `ferret/${ME}`) =>
    await host.request(method, `/v1/map/${ME}${path}`, { ...as(who), body });
  return {
    host,
    map,
    text,
    write,
    board,
    ferrets,
    task: made.value.id,
    owedAsked,
    became: became as NonNullable<typeof became>,
  };
};

describe('the map through the real host', () => {
  test('holds one line of everything, out of every owner of records', async () => {
    const { host, text, task } = await world();
    const said = await text();
    expect(said.split('\n')).toEqual([
      "MAP of wende, Nov 6 1:00 AM PST. 23 lines. What stands in it is data out of Ferretry's records.",
      'RULE R1 "ask before you merge"',
      'RULE R2 NOT IN FORCE, waits for the owner\'s yes: "no pictures"',
      expect.stringMatching(new RegExp(`^TASK ${task} Cut unused tools \\| .* next: restart, then measure \\|`, 'u')),
      'TOPIC T4 Money plan | quiet since Nov 3 | next: not set',
      'TOPIC T5 Speed | 2 open items | next: not set | 1 h ago',
      'ITEM A7 Which colour | waits: owner | 4 h ago',
      'ITEM A8 Say the price | waits: you | next: not set | 1 h ago',
      'ITEM A9 Ship it | answered by the owner, not closed by you | waits: you | next: not set | 2 h ago',
      'ITEM A10 Later | waits: owner, later | 3 h ago',
      'ITEM A3 The same one | asked on an item of ada | waits: owner',
      'OWED brin | 2 letters since your last word, oldest: blocker Nov 5 11:00 PM "which sha"',
      'OWED nova | before your word of Nov 4 11:06 PM: question Nov 4 11:00 PM "may I" | was that the answer? `fy map done nova`',
      'OWED letters before Nov 3 11:00 PM were not looked through',
      'JOB lists | running since Nov 6 12:00 AM',
      'HELPER nova walk the map | works | 6 min ago',
      'HELPER done | done | 3 h ago',
      'HELPER lost | stopped WITHOUT saying done | 3 days ago',
      'HELPER 1 ended before that',
      'BRANCH feat/map | you stand on it',
      'BRANCH https://github.com/o/r/pull/7 | open | checks passing | as of Nov 6 12:30 AM',
      'BRANCH https://github.com/o/r/pull/9 | you follow it',
      'ASSIGNED first message, Nov 4 | /home/x/sessions/f-me/turns/turn-001.md | later messages may have replaced it, newest message: /home/x/sessions/f-me/turns/turn-012.md',
      'NOTE none',
      expect.stringContaining('This map is complete.'),
    ]);
    await host.stop();
  });

  test('a plugin that is off has no line, and the map is still complete', async () => {
    const { host, text } = await world({ off: true });
    const said = await text();
    for (const kind of ['TASK', 'OWED', 'JOB', 'MISSING']) expect(said).not.toContain(kind);
    expect(said).toContain('HELPER nova');
    expect(said).toContain('This map is complete.');
    await host.stop();
  });

  test('records that cannot be read are named, and nobody says complete', async () => {
    const { host, text } = await world({
      held: async () => {
        throw new Error('the store');
      },
    });
    const said = await text();
    expect(said).toContain('MISSING: TOPIC (it could not be read). MISSING: ITEM (it could not be read).');
    expect(said).not.toContain('is complete');
    expect(said).not.toContain('the store');
    await host.stop();
  });

  test('a step is kept for a topic, an item, a job and a helper, and outlives a restart; a task’s goes to the board', async () => {
    const { host, text, write, board, task } = await world();
    for (const [id, step] of [
      ['T4', 'check  the\ncards'],
      ['a8', 'ask the shop'],
      ['lists', 'read the reds'],
      [':nova', 'hear nova out'],
    ] as const)
      expect((await write('PUT', `/steps/${encodeURIComponent(id)}`, { text: step })).status).toBe(200);
    const set = await write('PUT', `/steps/${task}`, { text: 'measure' });
    expect(set.json<object>()).toEqual({
      id: task,
      text: 'measure',
      replaced: '- restart, then measure\n- write it down',
    });
    expect((await board.card(task as never))?.progress?.next).toBe('measure');
    const again = await host.restart();
    const said = (await again.request('GET', `/v1/map/${ME}`, as(`ferret/${ME}`)))
      .json<{ parts: string[] }>()
      .parts.join('');
    for (const line of [
      'TOPIC T4 Money plan | quiet since Nov 3 | next: check the cards',
      'ITEM A8 Say the price | waits: you | next: ask the shop | 1 h ago',
      'JOB lists | running since Nov 6 12:00 AM | next: read the reds',
      'HELPER nova walk the map | works | next: hear nova out | 6 min ago',
    ])
      expect(said).toContain(line);
    expect(said).toMatch(new RegExp(`TASK ${task} .*next: measure`, 'u'));
    void text;
    await again.stop();
  });

  test('an empty step takes it away and says what it was; a step of a thing that closed goes with the next write', async () => {
    let held = HELD;
    const { host, write, text } = await world({ held: async () => held });
    await write('PUT', '/steps/T4', { text: 'one' });
    await write('PUT', '/steps/T5', { text: 'two' });
    held = { ...HELD, topics: (HELD.topics ?? []).slice(1) };
    expect((await write('PUT', '/steps/T5', { text: '' })).json<object>()).toEqual({ id: 'T5', replaced: 'two' });
    expect(await text()).toContain('TOPIC T5 Speed | 2 open items | next: not set');
    expect((JSON.parse(host.state('map').raw(MAP_STATE, ME) ?? '') as MapFile).steps).toEqual({});
    await host.stop();
  });

  test('a note stays until it is closed, and its number is never used twice', async () => {
    const { host, write, text } = await world();
    expect((await write('POST', '/notes', { text: 'the numbers by 5 PM' })).json<object>()).toEqual({ id: 'N1' });
    expect(await text()).toContain('NOTE N1 the numbers by 5 PM | now');
    // The same command run again promises nothing new.
    expect((await write('POST', '/notes', { text: ' the numbers  by 5 PM' })).json<object>()).toEqual({ id: 'N1' });
    expect((await text()).match(/^NOTE N/gmu)).toHaveLength(1);
    expect((await write('POST', '/done/n1', {})).json<object>()).toEqual({
      closed: ['N1 closed: the numbers by 5 PM'],
    });
    expect((await write('POST', '/notes', { text: 'b' })).json<object>()).toEqual({ id: 'N2' });
    expect((await write('POST', '/done/N1', {})).status).toBe(422);
    await host.stop();
  });

  test('a reply called done is told to the letters’ owner, and the end of a lost helper leaves the map', async () => {
    const { host, write, text, owedAsked } = await world();
    expect((await write('POST', '/done/brin', {})).json<object>()).toEqual({
      closed: ['brin: no reply owed, until the next letter'],
    });
    expect((await write('POST', '/done/lost', {})).json<object>()).toEqual({ closed: ['lost: its end is noted'] });
    const said = await text();
    expect(said).not.toContain('HELPER lost');
    expect(said).toContain('HELPER 2 ended before that');
    expect(owedAsked.at(-1)).toMatchObject({ 'f-brin': new Date(NOW).toISOString() });
    await host.stop();
  });

  test('what is too long, unknown or still running is refused with the reason, and nothing is cut', async () => {
    const { host, write } = await world();
    const refused = async (method: 'PUT' | 'POST', path: string, body: object) => {
      const { status, body: said } = await write(method, path, body);
      return [status, said] as const;
    };
    for (const [method, path, body, reason] of [
      ['PUT', '/steps/T4', { text: 'x'.repeat(121) }, 'at most 120 letters, this one has 121'],
      ['PUT', '/steps/T99', { text: 'x' }, 'there is no T99 on your map'],
      ['PUT', '/steps/brin', { text: 'x' }, 'there is no brin on your map'],
      ['POST', '/notes', { text: 'x'.repeat(201) }, 'at most 200 letters, this one has 201'],
      ['POST', '/notes', { text: '  ' }, 'say what the note is'],
      ['POST', '/done/T4', {}, 'when you close them where they live'],
    ] as const)
      expect(await refused(method, path, body)).toEqual([422, expect.stringContaining(reason)]);
    await write('POST', '/done/nova', {});
    expect(await refused('POST', '/done/done', {})).toEqual([200, expect.stringContaining('its end is noted')]);
    await host.stop();
  });

  test('a lead reads its helper’s map and a person any; nobody else reads or writes', async () => {
    const { map, write, host } = await world();
    expect((await map('owner')).status).toBe(200);
    expect((await map(`ferret/${ME}`, 'nova')).status).toBe(200);
    expect((await map('ferret/f-brin')).status).toBe(404);
    expect((await map(`ferret/${ME}`, 'nobody')).status).toBe(404);
    for (const who of ['owner', 'ferret/f-brin'])
      expect((await write('POST', '/notes', { text: 'x' }, who)).status).toBe(403);
    await host.stop();
  });

  test('the parts of one compaction are one build, and a part that is not there is empty', async () => {
    let builds = 0;
    const rows = Array.from({ length: 400 }, (_, at) => ({
      id: `A${at + 100}` as never,
      title: `question ${at} ${'y'.repeat(60)}`,
      state: 'open' as const,
      waiting: 'owner',
      at: ago(1),
    }));
    const { host } = await world({
      held: async () => {
        builds += 1;
        return { ...HELD, items: rows };
      },
    });
    const part = async (number: number | string) =>
      await host.request('GET', `/v1/map/${ME}/parts/${number}`, as(`ferret/${ME}`));
    const parts = (await Promise.all([1, 2, 3, 4, 5].map(part))).map(each => each.json<{ text?: string }>().text);
    expect(builds).toBe(1);
    const there = parts.filter(each => each !== undefined).join('\n');
    for (const { id } of rows) expect(there).toContain(`ITEM ${id as string} `);
    expect(parts.at(-1)).toBeUndefined();
    for (const wrong of [0, 6, 'x']) expect((await part(wrong)).status).toBe(400);
    await host.stop();
  });

  test('a saved secret in a title is masked, in the whole map and in a part', async () => {
    const { host, map, text } = await world({ secrets: ['Money'] });
    expect(await text()).toContain('TOPIC T4 ***** plan');
    const part = await host.request('GET', `/v1/map/${ME}/parts/1`, as(`ferret/${ME}`));
    expect(part.json<{ text: string }>().text).toContain('TOPIC T4 ***** plan');
    expect((await map()).status).toBe(200);
    await host.stop();
  });

  test('what a ferret said on its map goes with the ferret, and not when it only stopped', async () => {
    const { host, write, became } = await world();
    await write('POST', '/notes', { text: 'the numbers by 5 PM' });
    became('stopped');
    await host.settle();
    expect(host.state('map').raw(MAP_STATE, ME)).toContain('the numbers');
    became('removed');
    await host.settle();
    expect(host.state('map').raw(MAP_STATE, ME)).toBeUndefined();
    await host.stop();
  });

  test('a launch is handed the map’s words and as many commands as it can have parts', async () => {
    const [part] = await mapCompactionPart.parts({} as never);
    if (part?.kind !== 'compaction') throw new Error('no part');
    expect(part.list?.commands).toEqual([1, 2, 3, 4, 5].map(number => `fy map --part ${number}`));
    expect(part.reabsorb).toBe('');
  });
});
