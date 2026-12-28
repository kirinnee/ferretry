/**
 * What an app reads of one item over the MCP server: the item as the owner reads it, and whether it may be answered there. Of a
 * Request a ferret made nothing goes out but the one sentence; one of the program, and an ask from before, read as an id that is not there.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { RequestRaiseInput } from '../../../../contract/v2/index.ts';
import { ANSWER_IN_APP } from '../../../../contract/v2/index.ts';
import { HELD_CHANGE_KEY_PREFIX } from '../../../../daemon/lib/topics/held-change.ts';
import { agentIn, human } from '../routes/support.ts';
import { bodyOf, CHOICE, minutes, type RequestsRig, requestsRig } from './support.ts';

const overMcp = {
  actor: 'connector:cg_abcdefghij',
  credential: { kind: 'authenticated', tokenClass: 'connector', grant: 'cg_abcdefghij' },
} as const;

let r: RequestsRig;
beforeAll(async () => {
  r = await requestsRig();
});
afterAll(async () => await r.dispose());

const idOf = (answer: Awaited<ReturnType<RequestsRig['send']>>): string => {
  expect(answer.status, answer.body).toBe(200);
  return (bodyOf(answer) as { id: string }).id;
};
const agendaOf = async (who: object, title: string) => ({
  title,
  topic: idOf(await r.send('POST', '/v1/topics', who, { topic: { title, premise: 'P', tabs: [] } })),
  premise: 'P',
  whereWeAre: 'W',
  rounds: [CHOICE],
});
const ferrets = async (title: string, request?: object): Promise<string> => {
  const who = agentIn('f-own');
  return idOf(
    await r.send('POST', '/v1/agendas', who, {
      agenda: await agendaOf(who, title),
      ...(request === undefined ? {} : { request }),
    }),
  );
};
const parts = async (raiser: string, raiseKey: string): Promise<string> =>
  await r.topics.raiseAgenda(
    raiser,
    {
      agenda: { ...(await agendaOf(human, raiseKey)), context: '', links: { tasks: [], artifacts: [] } },
      urgency: 1,
    } as never,
    { requestId: raiseKey, raiseKey },
  );
const request = (problemKey: string) => ({
  expiresAt: r.iso(minutes(10)),
  default: 'park',
  problemKey,
  yes: ['allow'],
});
const read = async (who: object, id: string) => await r.send('GET', `/v1/agendas/${id}`, who);

test.each([
  ['what a ferret asks for itself', () => ferrets('Read the log?'), true],
  ['the yes to a design', () => parts('board', 'board.design:F1:v1'), false],
] as const)('%s is the owner’s read, and says whether it may be answered there', async (_name, raise, may) => {
  const id = await raise();
  const own = await read(human, id);
  expect(own.status).toBe(200);
  expect(own.body).not.toContain('answeredInChat');
  expect(bodyOf(await read(overMcp, id)) as unknown).toEqual({ ...(bodyOf(own) as object), answeredInChat: may });
});

test.each([
  ['a Request a ferret made', () => ferrets('May I?', request('k-ferret')), 403],
  [
    'a Request of the program',
    async () =>
      (
        await r.requests.raise(
          'logins',
          { title: 'Sign in?', premise: 'P', round: CHOICE, request: request('k-part') } as RequestRaiseInput,
          { requestId: 'part' },
        )
      ).id,
    404,
  ],
  ['a held setting', () => parts('kernel', `${HELD_CHANGE_KEY_PREFIX}one`), 404],
  [
    'an ask from before',
    async () =>
      await r.rig
        .service()
        .view('pulls')
        .raise({ kind: 'yesno', title: 'Old', why: 'W', raisedBy: 'daemon' }, { requestId: 'old' }),
    404,
  ],
] as const)('%s is not read there', async (_name, raise, status) => {
  const id = await raise();
  expect((await read(human, id)).status).toBe(200);
  const there = await read(overMcp, id);
  expect(there.status).toBe(status);
  if (status === 403) expect(bodyOf(there) as unknown).toEqual({ error: ANSWER_IN_APP, code: 'forbidden' });
  else expect(there.body).toBe((await read(overMcp, 'A99999')).body);
});
