/**
 * WHAT IS ANSWERED ONLY IN THE APP STAYS SO: an app that reaches this computer over the MCP server answers what a ferret asks for itself, and
 * nothing else, over the real routes and the real store. A Request, a question for a right, a held setting and an item of the program take none
 * of its replies, a Later included, and stay as they were.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RequestInput, RequestRaiseInput } from '../../../../contract/v2/index.ts';
import { ANSWER_IN_APP, answeredInChat, MERGE_QUESTION_KEY } from '../../../../contract/v2/index.ts';
import { HELD_CHANGE_KEY_PREFIX } from '../../../../daemon/lib/topics/held-change.ts';
import { agentIn, device, human } from '../routes/support.ts';
import { bodyOf, CHOICE, minutes, type RequestsRig, requestsRig } from './support.ts';

/** An approved connection of the MCP server: what it IS stands in its credential. */
const overMcp = {
  actor: 'connector:cg_abcdefghij',
  credential: { kind: 'authenticated', tokenClass: 'connector', grant: 'cg_abcdefghij' },
} as const;

let r: RequestsRig;
let seq = 0;
const rid = (): string => `in-app-${++seq}`;
beforeAll(async () => {
  r = await requestsRig();
});
afterAll(async () => await r.dispose());

const topicOf = async (who: object): Promise<string> =>
  (
    bodyOf(await r.send('POST', '/v1/topics', who, { topic: { title: `T ${rid()}`, premise: 'P', tabs: [] } })) as {
      id: string;
    }
  ).id;

/** What a ferret asks for itself; with `request`, its raise is a Request from the start. */
const ferrets = async (request?: object): Promise<string> => {
  const who = agentIn('f-own');
  const agenda = {
    title: 'Read the log?',
    topic: await topicOf(who),
    premise: 'P',
    whereWeAre: 'W',
    rounds: [CHOICE],
  };
  const body = { agenda, ...(request === undefined ? {} : { request }) };
  return (bodyOf(await r.send('POST', '/v1/agendas', who, body)) as { id: string }).id;
};

/** What a part of the program raises, under its own name and key. */
const parts = async (raiser: string, key: string): Promise<string> =>
  await r.topics.raiseAgenda(
    raiser,
    {
      agenda: {
        title: 'It needs one answer',
        topic: await topicOf(human),
        premise: 'P',
        context: '',
        whereWeAre: 'W',
        rounds: [CHOICE],
        links: { tasks: [], artifacts: [] },
      },
      urgency: 1,
    } as never,
    { requestId: rid(), raiseKey: `${key}${rid()}` },
  );

const aRequest = async (over: Partial<RequestInput> = {}): Promise<string> =>
  (
    await r.requests.raise(
      'logins',
      {
        title: 'Sign in?',
        premise: 'P',
        round: CHOICE,
        request: { expiresAt: r.iso(minutes(10)), default: 'deny', problemKey: `k-${rid()}`, yes: ['allow'], ...over },
      } as RequestRaiseInput,
      { requestId: rid() },
    )
  ).id;

// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever JSON the route sent
const read = async (id: string) => bodyOf(await r.send('GET', `/v1/agendas/${id}`, human)) as any;
const reply = async (who: object, id: string, said: object) =>
  await r.send('POST', `/v1/agendas/${id}/answer`, who, { etag: (await read(id)).etag, reply: said });

const REPLIES = [
  { type: 'choice', choice: 'allow' },
  { type: 'choice', choice: 'allow', match: 'main' },
  { type: 'choice', choice: 'deny' },
  { type: 'words', text: 'Go on.' },
  { type: 'later' },
] as const;

const IN_APP = [
  ['a Request of the program', () => aRequest()],
  ['a Request whose yes wants a typed word', () => aRequest({ match: { yes: 'allow', text: 'main' } })],
  [
    'a Request a ferret raised',
    () => ferrets({ expiresAt: r.iso(minutes(10)), default: 'park', problemKey: `k-${rid()}`, yes: ['allow'] }),
  ],
  ['the yes to a design', () => parts('board', 'board.design:F1:')],
  ['a topic going on by itself', () => parts('board', 'board.autonomy:')],
  ['a merge', () => parts('git-accounts', MERGE_QUESTION_KEY)],
  ['a held setting', () => parts('kernel', HELD_CHANGE_KEY_PREFIX)],
  ['an item of the program', () => parts('pulls', 'other:')],
] as const;

describe('over the MCP server', () => {
  test.each(IN_APP)('%s takes no reply, and stays as it was', async (_name, raise) => {
    const id = await raise();
    const before = await read(id);
    for (const said of REPLIES) {
      const refused = await reply(overMcp, id, said);
      expect([refused.status, bodyOf(refused)] as unknown, JSON.stringify(said)).toEqual([
        403,
        { error: ANSWER_IN_APP, code: 'forbidden' },
      ]);
    }
    expect(await read(id)).toEqual(before);
    expect(before).toMatchObject({ state: 'open' });
    // The same item in the app: the reply is heard.
    expect((await reply(device(), id, { type: 'later' })).status).toBe(200);
  });

  test('what a ferret asks for itself is answered: a choice, words, and a Later that says when', async () => {
    const chosen = await ferrets();
    expect((await reply(overMcp, chosen, { type: 'choice', choice: 'deny' })).status).toBe(200);
    expect(await read(chosen)).toMatchObject({ state: 'answered', closedAs: 'answered' });
    expect((await reply(overMcp, await ferrets(), { type: 'words', text: 'Read only the end.' })).status).toBe(200);
    const until = r.iso(minutes(60));
    const later = await reply(overMcp, await ferrets(), { type: 'later', until });
    expect(bodyOf(later) as unknown).toEqual({ answered: true, until });
  });

  test('it is known by its credential, not by its name: the owner’s fy is heard on the same items', async () => {
    expect((await reply(human, await parts('pulls', 'other:'), { type: 'choice', choice: 'allow' })).status).toBe(200);
    const named = { ...human, actor: 'connector:cg_abcdefghij' };
    expect((await reply(named, await parts('pulls', 'other:'), { type: 'choice', choice: 'allow' })).status).toBe(200);
    const unnamed = { ...overMcp, actor: 'admin-cli' };
    expect((await reply(unnamed, await parts('pulls', 'other:'), { type: 'choice', choice: 'allow' })).status).toBe(
      403,
    );
  });
});

test('the one rule: a ferret’s own item, with no Request on it and no right it gives', () => {
  const own = { raisedBy: 'agent', raiser: 'f-own', raiseKey: null };
  expect(answeredInChat(own)).toBe(true);
  expect(answeredInChat({ raisedBy: 'agent' })).toBe(true);
  expect(answeredInChat({ ...own, raisedBy: 'daemon' })).toBe(false);
  expect(answeredInChat({ ...own, raisedBy: 'human' })).toBe(false);
  expect(answeredInChat({ ...own, request: {} })).toBe(false);
  expect(answeredInChat({ ...own, raiser: 'board', raiseKey: 'board.design:F1:v1' })).toBe(false);
});
