/**
 * Searching the two objects (Work wiring E22b), on a real asks.sqlite: a topic's tabs and an agenda's current round are found by their
 * words, `kind` reads the ask row's own kind, `topic` finds the topic AND its agendas, and a rewrite re-indexes with no hand kick.
 * Nothing here starts the index job by hand: the topic service's own change publication does (`AsksService.changed`).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AskSearchQuery } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { searchAs } from '../../../support/daemon/search-as.ts';

let rig: AsksRig;
let topics: TopicsService;
let n = 0;
const meta = () => ({ requestId: `r${String(++n)}` });

beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: (() => 'unavailable') as never,
  });
  // The index is made once (it is empty): after this only `settled()` is awaited, never a kick.
  rig.service().kickSearchIndex();
  await rig.service().settled();
});
afterAll(async () => await rig.dispose());

const search = async (q: string, more: Partial<AskSearchQuery> = {}) => {
  await rig.service().settled();
  return await searchAs(rig, 'owner-probe')({ q, ...more } as never);
};
const ids = async (q: string, more: Partial<AskSearchQuery> = {}): Promise<string[]> =>
  (await search(q, more)).hits.map(hit => hit.ask.id).sort();

const topic = async (title: string, tabBody: string) =>
  await topics.createTopic(
    'vault',
    {
      topic: {
        title,
        premise: 'the premise',
        context: '',
        tabs: [{ id: 'notes', title: 'Notes', type: 'summary', body: tabBody }],
      },
      urgency: 1,
    },
    meta(),
  );
const agenda = async (on: string, title: string, after: string) =>
  await topics.createAgenda(
    'vault',
    {
      agenda: {
        title,
        topic: on,
        premise: 'why now',
        context: '',
        whereWeAre: 'where we are',
        rounds: [{ action: { type: 'got-it' }, after }],
        links: { tasks: [], artifacts: [] },
      },
      urgency: 1,
    } as never,
    meta(),
  );

describe('a topic write starts the index job itself', () => {
  test('the first search after a topic write finds it, complete', async () => {
    const t = await topic('Okapiwombat census', 'plain');
    await rig.service().settled();
    const first = await searchAs(rig, 'owner-probe')({ q: 'okapiwombat' } as never);
    expect(first.partial).toBe(false);
    expect(first.hits.map(hit => hit.ask.id)).toEqual([t.id]);
  });
});

describe('the kind and topic filters, over topics and agendas', () => {
  test('a tab word finds the topic; the kind says which; --topic finds both', async () => {
    const t = await topic('Gnu herd', 'the quokkaword lives in a tab');
    const a = await agenda(t.id, 'Herd decision', 'after the reply: zebrafinch plan');
    const other = await topic('Other', 'unrelated');
    const stray = await agenda(other.id, 'Stray', 'the quokkaword is also here');

    expect(await ids('quokkaword', { kind: 'topic' })).toEqual([t.id]);
    expect(await ids('quokkaword', { kind: 'agenda' })).toEqual([stray.id]);
    expect(await ids('zebrafinch', { kind: 'agenda' })).toEqual([a.id]);
    expect(await ids('zebrafinch', { kind: 'topic' })).toEqual([]);
    expect(await ids('quokkaword')).toEqual([t.id, stray.id].sort());

    // The topic itself AND the agendas written on it, in any spelling of the key.
    expect(await ids('herd', { topic: t.id as never })).toEqual([t.id, a.id].sort());
    expect(await ids('herd', { topic: `x/${t.id}` as never })).toEqual([a.id]);
    expect(await ids('herd', { topic: t.id as never, kind: 'agenda' })).toEqual([a.id]);
    expect(await ids('herd', { topic: t.id as never, kind: 'topic' })).toEqual([t.id]);
    expect(await ids('quokkaword', { topic: t.id as never })).toEqual([t.id]);
  });

  test('a rewrite of the topic’s tab re-indexes it with no hand kick', async () => {
    const t = await topic('Rewritten', 'the oldtabword is here');
    expect(await ids('oldtabword', { kind: 'topic' })).toEqual([t.id]);
    const shown = (await rig
      .service()
      .view('owner-probe')
      .show(t.id as never)) as { version: number };
    const done = await topics.replaceTopic(
      'vault',
      t.id as never,
      {
        etag: `${t.id}.v${String(shown.version)}`,
        topic: {
          title: 'Rewritten',
          premise: 'the premise',
          context: '',
          tabs: [{ id: 'notes', title: 'Notes', type: 'summary', body: 'the newtabword is here' }],
        },
      },
      meta(),
    );
    expect(done.changed).toBe(true);
    expect(await ids('oldtabword', { kind: 'topic' })).toEqual([]);
    expect(await ids('newtabword', { kind: 'topic' })).toEqual([t.id]);
  });

  test('an ask raised the ordinary way is no topic, and is still found as an agenda (E22 answered so)', async () => {
    const raised = await rig
      .service()
      .view('owner-probe')
      .raise(
        { kind: 'yesno', title: 'Ordinary pangolin ask', why: 'because', raisedBy: 'human' } as never,
        { requestId: 'plain-1' } as never,
      );
    expect(await ids('pangolin')).toEqual([String(raised)]);
    expect(await ids('pangolin', { kind: 'topic' })).toEqual([]);
    expect(await ids('pangolin', { kind: 'agenda' })).toEqual([String(raised)]);
  });
});
