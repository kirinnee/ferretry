/**
 * THE DEVICE AND THE MACHINE SAY THE SAME, over the real store: what `toldOfReply` works out from the item as a page read it is, letter for letter,
 * what the machine then types into the ferret, under the same id; and the answer to the POST says whom the words go to.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import {
  type AgendaRead,
  answerOfResponse,
  type AskFull,
  type AskRow,
  deviceGiver,
  type ItemAct,
  itemOfAsk,
  itemOfRound,
  toldOfAct,
  toldOfReply,
} from '../../../../contract/v2/index.ts';
import { ASKED_TAIL, TOLD_TAIL } from '../../../../contract/v2/reply-part.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
const WREN = 'f-wren';
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
  call = routeDispatcher(topicRoutes(topics, undefined, true));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, who: object, body?: unknown, requestId?: string) => {
  const response = await call({
    method,
    path,
    headers: { ...who, ...(requestId === undefined ? {} : { 'x-fy-request-id': requestId }) } as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect([response.status, response.status === 200 ? '' : String(response.body)]).toEqual([200, '']);
  return jsonBody(response) as Record<string, unknown>;
};

const raised = async (title: string, over: Record<string, unknown>): Promise<string> => {
  const made = await send('POST', '/v1/agendas', agentIn(WREN), {
    newItem: { reason: 'a different question from the others' },
    item: itemFile({
      newTopic: `About ${title}`,
      title,
      about: 'A garden that lives.',
      context: 'The garden has four beds. Two are dry since Monday.',
      where: 'The can is full.',
      need: 'Say what you want.',
      tabs: 'not-needed',
      after: 'It will be done.',
      ...over,
    }),
  });
  return made.id as string;
};

const delivered = async (): Promise<readonly { ferret: string; text: string; id: string }[]> => {
  const sent: { ferret: string; text: string; id: string }[] = [];
  await new OutboxDrainer({
    store: rig.store(),
    nowMs: () => Date.now(),
    warn: message => void sent.push({ ferret: 'warned', text: message, id: '' }),
    delivery: () => ({ send: async (ferret, text, id) => void sent.push({ ferret, text, id }) }),
  }).drain();
  return sent;
};

type Reply = Parameters<typeof toldOfReply>[1];

/** The item as the page holds it: its row in the list, and the read of its round. */
const asRead = async (id: string): Promise<{ readonly read: AgendaRead; readonly row: AskRow }> => ({
  read: (await send('GET', `/v1/agendas/${id}`, human)) as unknown as AgendaRead,
  row: (await rig.service().show(id as never)) as AskRow,
});

const toldBy = ({ read, row }: { readonly read: AgendaRead; readonly row: AskRow }, reply: Reply) =>
  toldOfReply(
    {
      id: row.id,
      title: row.title,
      kind: row.type,
      raisedBy: row.raisedBy,
      from: row.from,
      rounds: read.agenda.rounds,
      premise: read.agenda.premise,
      whereWeAre: read.agenda.whereWeAre,
      context: read.agenda.context,
      page: read.page as never,
      steps: read.page?.steps,
      ticked: Object.keys(read.page?.ticks.done ?? {}),
    },
    reply,
  );

const OPTIONS = {
  type: 'choice',
  options: [{ label: 'Roses' }, { label: 'Ferns' }, { label: 'Both of them' }],
  recommended: 'Ferns',
  why: 'They are the driest.',
};
const FIELDS = {
  type: 'form',
  fields: [
    {
      id: 'when',
      type: 'one',
      label: 'When shall it be?',
      name: 'When',
      options: [{ label: 'Now' }, { label: 'Later' }],
    },
    { id: 'note', type: 'text', label: 'Anything else?', name: 'Note' },
  ],
};
/** Two questions with the same two answers: each says which was pressed there. */
const YES_NO = {
  type: 'form',
  fields: [
    { id: 'old', type: 'yesno', label: 'Dig up the old one?', name: 'Old one' },
    { id: 'new', type: 'yesno', label: 'Plant a new one?', name: 'New one' },
  ],
};
const STEPS = {
  type: 'todo',
  steps: [
    { id: 'fill', text: 'Fill the can' },
    { id: 'pour', text: 'Pour it out' },
  ],
};

const CASES: readonly (readonly [string, Record<string, unknown>, (read: AgendaRead) => Reply])[] = [
  ['a Got it', { type: 'got-it' }, () => ({ type: 'got-it' })],
  ['a Got it with words', { type: 'got-it' }, () => ({ type: 'got-it', text: 'thanks,\nall fine' })],
  ['typed words', { type: 'got-it' }, () => ({ type: 'words', text: 'Neither: it rained.' })],
  [
    'a pick',
    OPTIONS,
    read => ({ type: 'choice', choice: read.action.type === 'choice' ? (read.action.options[2]?.id ?? '') : '' }),
  ],
  [
    'a pick with words',
    OPTIONS,
    read => ({
      type: 'choice',
      choice: read.action.type === 'choice' ? (read.action.options[1]?.id ?? '') : '',
      text: 'but only the front row',
    }),
  ],
  // What the agenda's box holds beside its words goes as words: each file by its token, after a blank line.
  [
    'words with a file',
    OPTIONS,
    () => ({ type: 'words', text: 'Like in this plan.\n\n%attachment:0123456789/plan.pdf' }),
  ],
  ['words on a choice', OPTIONS, () => ({ type: 'words', text: 'Ask me tomorrow.' })],
  ['a form, one field left empty', FIELDS, () => ({ type: 'form', values: { when: 'Now' }, text: 'and be quick' })],
  ['a form of two yes or no', YES_NO, () => ({ type: 'form', values: { old: 'No', new: 'Yes' } })],
  ['a form answered in words', FIELDS, () => ({ type: 'words', text: 'Not now.' })],
  ['a to-do with one step done', STEPS, () => ({ type: 'form', values: { steps: ['Fill the can'] } })],
];

for (const [name, item, replyOf] of CASES)
  test(`${name}: the device knows the id, the ferret and the very words before the machine has them`, async () => {
    const id = await raised(`Bed of ${name}`, item);
    const held = await asRead(id);
    const reply = replyOf(held.read);
    const ours = toldBy(held, reply);
    const answered = await send('POST', `/v1/agendas/${id}/answer`, human, { etag: held.read.etag, reply });
    expect(answered).toEqual({ answered: true, told: WREN });
    expect((await delivered()).map(each => ({ ...each }))).toEqual([
      { ferret: ours?.ferret ?? '', text: ours?.text ?? '', id: ours?.id ?? '' },
    ]);
    // Only words alone may have been meant for something else; what asked nothing does not come back.
    const tail = reply.type !== 'words' ? undefined : item.type === 'got-it' ? TOLD_TAIL : ASKED_TAIL;
    for (const each of [ASKED_TAIL, TOLD_TAIL])
      expect(ours?.text.includes(`(${each}): in their own words`)).toBe(each === tail);
  });

test('a repeat of the request, and the same reply from another device, hear the same ferret; a Later names none', async () => {
  const id = await raised('Shall we prune', { type: 'got-it' });
  const { read } = await asRead(id);
  const path = `/v1/agendas/${id}/answer`;
  const later = await send('POST', path, human, { etag: read.etag, reply: { type: 'later' } });
  expect('told' in later).toBe(false);
  const { read: now } = await asRead(id);
  const body = { etag: now.etag, reply: { type: 'words', text: 'Yes, all of it.' } };
  for (const request of ['once-1', 'once-1', 'twice-2'])
    expect(await send('POST', path, human, body, request)).toEqual({ answered: true, told: WREN });
  expect(await delivered()).toHaveLength(1);
});

/** An act that names no round has its id from who gives it: the device says it with the id it is paired under. */
const ACTS: readonly (readonly [string, Record<string, unknown>, ItemAct])[] = [
  ['a yes', { kind: 'yesno' }, { action: 'resolve', response: { kind: 'permission', decision: 'approve' } }],
  [
    'a no with words',
    { kind: 'yesno' },
    { action: 'resolve', response: { kind: 'permission', decision: 'reject' }, note: ' not on a Monday ' },
  ],
  [
    'a permission',
    { kind: 'permission' },
    { action: 'resolve', response: { kind: 'permission', decision: 'approve' } },
  ],
  [
    'a pick of an older kind',
    { kind: 'choice', options: [{ label: 'Roses' }, { label: 'Ferns' }] },
    { action: 'resolve', response: { kind: 'multiple-choice', choice: 'Ferns' } },
  ],
  ['a bare Got it on a notice', { kind: 'notice' }, { action: 'resolve' }],
  ['a Got it with words on a notice', { kind: 'notice' }, { action: 'resolve', note: 'thanks' }],
  ['not needed', { kind: 'yesno' }, { action: 'dismiss', note: 'it rained' }],
];

for (const [name, item, act] of ACTS)
  test(`an act, ${name}: the device's row and the machine's send are the same, or there is neither`, async () => {
    const title = `Bed of an act: ${name}`;
    const id = await rig
      .service()
      .view(WREN)
      .raise({ title, why: 'why', raisedBy: 'agent', from: WREN, ...item } as never, {
        requestId: `raise-${name.replaceAll(' ', '-')}`,
      });
    const row = (await rig.service().show(id as never)) as AskFull;
    const by = deviceGiver('fy_dev_made_up');
    const requestId = `req-${name.replaceAll(' ', '-')}`;
    const ours = toldOfAct(
      {
        id: row.id,
        title: row.title,
        kind: row.type,
        raisedBy: row.raisedBy,
        from: row.from,
        asks: itemOfAsk({ id: row.id, title: row.title, kind: row.type, why: row.why, options: row.options }),
      },
      act,
      by,
      requestId,
    );
    const asks = rig.service().view('agenda');
    if (act.action === 'dismiss') await asks.close(id, { reason: 'dismissed', note: 'it rained' }, { requestId, by });
    else await asks.answer(id, answerOfResponse(act.response, act.note, undefined), { requestId, by });
    expect(await delivered()).toEqual(
      ours === undefined ? [] : [{ ferret: ours.ferret, text: ours.text, id: ours.id }],
    );
    expect(ours === undefined).toBe(name === 'a bare Got it on a notice');
  });

test('an agenda item closed as not needed: the question stands in both texts, the same', async () => {
  const id = await raised('Shall we weed', OPTIONS);
  const { read, row } = await asRead(id);
  const by = deviceGiver('fy_dev_made_up');
  const asks = itemOfRound(row.id, row.title, read.agenda, read.page as never);
  const ours = toldOfAct(
    { id: row.id, title: row.title, kind: row.type, raisedBy: row.raisedBy, from: row.from, asks },
    { action: 'dismiss' },
    by,
    'req-weed',
  );
  await rig
    .service()
    .view('agenda')
    .close(row.id, { reason: 'dismissed' }, { requestId: 'req-weed' as never, by });
  expect(await delivered()).toEqual([{ ferret: WREN, text: ours?.text ?? '', id: ours?.id ?? '' }]);
  expect(ours?.text).toContain('Roses');
});

test('putting an item off, and taking that back, are told to nobody', () => {
  const item = { id: 'A5', title: 'Bed', kind: 'yesno', raisedBy: 'agent', from: WREN };
  for (const action of ['snooze', 'unsnooze']) expect(toldOfAct(item, { action }, 'device:x', 'r')).toBeUndefined();
});
