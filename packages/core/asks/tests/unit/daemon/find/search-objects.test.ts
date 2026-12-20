/**
 * Work wiring E22b, unit tier on a real `asks.sqlite`: the search reads the ask row's own kind (`topic`, `agenda`), a topic's tabs and an
 * agenda's current round are indexed from their documents (masked like every other text), `topic` names the topic AND its agendas, and a
 * write of a document marks its ask by a trigger.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { ASK_OBJECT_KINDS, AskSearchQuerySchema } from '../../../../contract/v2/index.ts';
import { searchPlans } from '../../../../daemon/find/search.ts';
import { ASKS_SCHEMA } from '../../../../daemon/lib/store/schema.ts';
import { ASK_OBJECT_SEARCH_SCHEMA } from '../../../../daemon/lib/store/search-schema.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { searchAs } from '../../../support/daemon/search-as.ts';
import { SECRET } from '../../../support/daemon/find-rig.ts';

const rig = await asksRig({ secrets: [SECRET] });
afterAll(async () => await rig.dispose());
const topics = new TopicsService({
  store: rig.store(),
  asks: rig.service(),
  clock: { now: () => '2030-01-01T00:00:00.000Z' },
  publish: { changed: payload => rig.service().changed(payload) },
  activity: (() => 'unavailable') as never,
});
let n = 0;
const meta = () => ({ requestId: `u${String(++n)}` });
const ids = async (q: string, more: Record<string, unknown> = {}): Promise<string[]> => {
  await rig.service().settled();
  return (await searchAs(rig, 'probe')({ q, ...more } as never)).hits.map(hit => hit.ask.id as string).sort();
};
const tab = (body: string) => ({ id: 'notes', title: 'Notes', type: 'summary', body });
const make = async (title: string, body: string) =>
  await topics.createTopic(
    'vault',
    { topic: { title, premise: 'premise', context: '', tabs: [tab(body)] }, urgency: 1 },
    meta(),
  );
const agendaOn = async (topic: string, title: string, action: unknown, after: string) =>
  await topics.createAgenda(
    'vault',
    {
      agenda: {
        title,
        topic,
        premise: 'why',
        context: '',
        whereWeAre: 'sitting at the harbourword',
        rounds: [{ action, after }],
        links: { tasks: [], artifacts: [] },
      },
      urgency: 1,
    } as never,
    meta(),
  );

describe('the plans', () => {
  const plan = (query: Record<string, unknown>) =>
    searchPlans(AskSearchQuerySchema.parse({ q: 'tapir', ...query }), ['tapir']).page;
  test('a kind is the row’s own kind, a bare topic is the item or an agenda on it, a qualified one also names the board', () => {
    const kind = plan({ kind: 'agenda' });
    // `agenda` is every ask that is not a topic (the items `fy agenda add` raises included); `topic` is the topic rows.
    expect(kind.sql).toContain("k.kind <> 'topic'");
    expect(plan({ kind: 'topic' }).sql).toContain("k.kind = 'topic'");
    const bare = plan({ topic: 'A12' });
    expect(bare.sql).toContain('o.topic_id = ?');
    expect(bare.sql).not.toContain('board = ?');
    expect(bare.params.filter(value => value === 12)).toHaveLength(2);
    const qualified = plan({ topic: 'lead/A12' });
    expect(qualified.sql).toContain('board = ?');
    expect(qualified.params.filter(value => value === 'lead')).toHaveLength(2);
    expect(plan({}).sql).not.toContain('k.kind');
    expect(ASK_OBJECT_KINDS).toEqual(['topic', 'agenda']);
  });
  test('refuses a kind that is not an object and a topic that is no id', () => {
    expect(AskSearchQuerySchema.safeParse({ q: 'x', kind: 'yesno' }).success).toBe(false);
    expect(AskSearchQuerySchema.safeParse({ q: 'x', topic: 'lead/' }).success).toBe(false);
    expect(AskSearchQuerySchema.safeParse({ q: 'x', topic: 'A0' }).success).toBe(false);
  });
});

describe('what is indexed of the two objects', () => {
  test('a topic’s tabs (title and body) and an agenda’s where-we-are and current round are found; a closed round is not', async () => {
    const t = await make('Marsupial census', 'the quokkaword lives in a tab');
    expect(await ids('quokkaword', { kind: 'topic' })).toEqual([t.id]);
    expect(await ids('Notes', { kind: 'topic' })).toEqual([t.id]);
    const choice = await agendaOn(
      t.id,
      'Pick one',
      {
        type: 'choice',
        options: [
          { id: 'a', label: 'Fennelway', detail: 'the slow road' },
          { id: 'b', label: 'Other way' },
        ],
        recommended: 'a',
        why: 'because wombatreason',
      },
      'afterword pangolinplan',
    );
    for (const word of ['harbourword', 'pangolinplan', 'wombatreason', 'fennelway', 'slow'])
      expect(await ids(word, { kind: 'agenda' })).toEqual([choice.id]);
    expect(await ids('pangolinplan', { kind: 'topic' })).toEqual([]);
    const form = await agendaOn(
      t.id,
      'Fill in',
      { type: 'form', fields: [{ id: 'name', type: 'text', label: 'Quillfield' }] },
      'later words',
    );
    expect(await ids('quillfield', { kind: 'agenda' })).toEqual([form.id]);
  });

  test('a form round is found by its field question and short name and by the label and description of every pick-one and pick-many option; a rewritten round drops the old option text', async () => {
    const t = await make('Deploy census', 'plain');
    const field = (over: Record<string, unknown>) => ({ id: 'region', type: 'one', label: 'Which region?', ...over });
    const form = await agendaOn(
      t.id,
      'Where to deploy',
      {
        type: 'form',
        fields: [
          field({
            name: 'Deployment',
            options: [{ label: 'Quokkaplatform', description: 'Independent options' }, { label: 'Zebracloud' }],
            recommended: ['Quokkaplatform'],
          }),
          field({
            id: 'extras',
            type: 'many',
            label: 'Which extras?',
            options: [{ label: 'Okapimetrics', description: 'Dashboards on top' }, { label: 'Lemurlogs' }],
          }),
        ],
      },
      'after choosing',
    );
    for (const word of [
      'region',
      'deployment',
      'quokkaplatform',
      'independent',
      'zebracloud',
      'okapimetrics',
      'dashboards',
      'lemurlogs',
    ])
      expect(await ids(word, { kind: 'agenda' })).toEqual([form.id]);
    const shown = (await rig
      .service()
      .view('probe')
      .show(form.id as never)) as { version: number };
    await topics.replaceAgenda(
      'vault',
      form.id as never,
      {
        etag: `${form.id}.v${String(shown.version)}`,
        agenda: {
          title: 'Where to deploy',
          topic: t.id,
          premise: 'why',
          context: '',
          whereWeAre: 'sitting at the harbourword',
          rounds: [
            {
              action: {
                type: 'form',
                fields: [
                  field({ options: [{ label: 'Narwhalnet', description: 'Replaced pick' }, { label: 'Zebracloud' }] }),
                ],
              },
              after: 'after choosing',
            },
          ],
          links: { tasks: [], artifacts: [] },
        },
      } as never,
      meta(),
    );
    expect(await ids('narwhalnet', { kind: 'agenda' })).toEqual([form.id]);
    expect(await ids('replaced', { kind: 'agenda' })).toEqual([form.id]);
    for (const gone of ['quokkaplatform', 'okapimetrics', 'deployment'])
      expect(await ids(gone, { kind: 'agenda' })).toEqual([]);
  });

  test('the vault masks a secret in a form option before it enters the index', async () => {
    await agendaOn(
      (await make('Option host', 'plain')).id,
      'Pick with a secret',
      {
        type: 'form',
        fields: [
          {
            id: 'k',
            type: 'one',
            label: 'Which?',
            options: [{ label: `Key ${SECRET}`, description: `also ${SECRET}` }, { label: 'Safe pick' }],
          },
        ],
      },
      'after',
    );
    expect(await ids(SECRET)).toEqual([]);
    expect(await ids('safe', { kind: 'agenda' })).toHaveLength(1);
  });

  test('the vault masks a secret in a tab before it enters the index', async () => {
    await make('Secret holder', `token ${SECRET} inside`);
    expect(await ids(SECRET)).toEqual([]);
  });

  test('a write of the document alone marks the ask (the trigger), and the old words leave', async () => {
    const t = await make('Trigger topic', 'firstwording');
    expect(await ids('firstwording')).toEqual([t.id]);
    const shown = (await rig
      .service()
      .view('probe')
      .show(t.id as never)) as { version: number };
    await topics.replaceTopic(
      'vault',
      t.id as never,
      {
        etag: `${t.id}.v${String(shown.version)}`,
        topic: { title: 'Trigger topic', premise: 'premise', context: '', tabs: [tab('secondwording')] },
      },
      meta(),
    );
    expect(await ids('firstwording')).toEqual([]);
    expect(await ids('secondwording')).toEqual([t.id]);
  });
});

describe('the topic filter over a topic and its agendas', () => {
  test('finds the topic and its agendas, by bare id or qualified key, and nothing outside them', async () => {
    const t = await make('Gnu herd', 'plain');
    const a = await agendaOn(t.id, 'Gnu herd decision', { type: 'got-it' }, 'after');
    const other = await make('Gnu elsewhere', 'plain');
    const stray = await agendaOn(other.id, 'Gnu stray', { type: 'got-it' }, 'after');
    expect(await ids('gnu', { topic: t.id })).toEqual([t.id, a.id].sort());
    expect(await ids('gnu', { topic: t.id, kind: 'agenda' })).toEqual([a.id]);
    expect(await ids('gnu', { topic: `lead/${t.id}` })).toEqual([a.id]);
    expect(await ids('gnu', { topic: other.id })).toEqual([other.id, stray.id].sort());
  });
});

describe('the schema', () => {
  test('the object triggers are one run of the tail, each one CREATE TRIGGER, and only CREATE statements follow them (append-only)', () => {
    const at = ASKS_SCHEMA.indexOf(ASK_OBJECT_SEARCH_SCHEMA[0] as string);
    expect(ASKS_SCHEMA.slice(at, at + ASK_OBJECT_SEARCH_SCHEMA.length)).toEqual([...ASK_OBJECT_SEARCH_SCHEMA]);
    for (const later of ASKS_SCHEMA.slice(at)) expect(later).toMatch(/^CREATE /u);
    for (const statement of ASK_OBJECT_SEARCH_SCHEMA) expect(statement).toMatch(/^CREATE TRIGGER /u);
  });
});
