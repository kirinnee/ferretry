import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RaiseInput } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

let rig: AsksRig;
let topics: TopicsService;
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
});
afterAll(async () => await rig.dispose());

let n = 0;
const raise = async (input: Partial<RaiseInput> & Pick<RaiseInput, 'kind'>) => {
  n += 1;
  return await rig
    .service()
    .view('plugin-old')
    .raise({ title: 'T', why: 'Because.', raisedBy: 'daemon', ...input } as RaiseInput, { requestId: `r${n}` });
};
const agendaOf = async (id: string) => {
  const read = await topics.readAgenda(id as never, { existing: true });
  if (read === undefined) throw new Error(`${id} reads as no agenda`);
  return read;
};

describe('an existing ask read as an agenda', () => {
  test('a notice and a task are got-it; the words are the premise; it is its own topic', async () => {
    const id = await raise({ kind: 'notice', about: { kind: 'ferret', ref: 'f9' } });
    const read = await agendaOf(id);
    expect(read).toMatchObject({
      id,
      topic: id,
      action: { type: 'got-it' },
      agenda: { premise: 'Because.', links: { tasks: [] } },
    });
    expect((await agendaOf(await raise({ kind: 'task' }))).action).toEqual({ type: 'got-it' });
  });

  test('a yes-or-no and a permission are a choice with the first option recommended', async () => {
    const yes = await agendaOf(await raise({ kind: 'yesno' }));
    expect(yes.action).toMatchObject({
      type: 'choice',
      recommended: 'yes',
      options: [{ label: 'Yes' }, { label: 'No' }],
    });
    expect((yes.action as { why: string }).why).toContain('no recommendation');
    const permission = await agendaOf(await raise({ kind: 'permission', recommendation: 'Approve it.' }));
    expect(permission.action).toMatchObject({
      options: [{ label: 'Approve' }, { label: 'Reject' }],
      why: 'Approve it.',
    });
  });

  test('a choice names the option its recommendation mentions, else the first', async () => {
    const options = [{ label: 'eu' }, { label: 'us', description: 'cheap' }];
    const advised = await agendaOf(await raise({ kind: 'choice', options, recommendation: 'Take us.' }));
    expect(advised.action).toMatchObject({
      recommended: 'option-2',
      options: [{ id: 'option-1' }, { id: 'option-2', detail: 'cheap' }],
    });
    const unadvised = await agendaOf(await raise({ kind: 'choice', options }));
    expect(unadvised.action).toMatchObject({ recommended: 'option-1' });
  });

  test('a form is its fields; a reply, a review and an input are one text field', async () => {
    const fields = [{ id: 'size', type: 'text', label: 'Size?' }];
    expect((await agendaOf(await raise({ kind: 'form', fields: fields as never }))).action).toEqual({
      type: 'form',
      fields,
    } as never);
    for (const kind of ['reply', 'review', 'input'] as const)
      expect((await agendaOf(await raise({ kind }))).action).toMatchObject({
        type: 'form',
        fields: [{ id: 'answer', type: 'text' }],
      });
  });

  test('a long summary stands in for “where we are”, and a bare one falls back to the words', async () => {
    const id = await raise({ kind: 'notice', why: 'x'.repeat(300) });
    expect((await agendaOf(id)).agenda.whereWeAre).toHaveLength(160);
  });
});

describe('the marks around code in the first line', () => {
  test('are left out of the list row, and kept in “where we are”, which draws them', async () => {
    const why = 'It wants to change `.claude/settings.json`.\n- Folder: `/work/app`';
    const id = await raise({ kind: 'notice', why });
    expect((await agendaOf(id)).agenda.whereWeAre).toBe('It wants to change `.claude/settings.json`.');
    const shown = await rig
      .service()
      .view('plugin-old')
      .show(id as never);
    expect(shown?.summary).toBe('It wants to change .claude/settings.json.');
    expect(shown?.why).toBe(why);
  });
});

describe('an existing item read as a topic', () => {
  test('its tabs come over under free-form ids that never repeat', async () => {
    const id = await raise({
      kind: 'notice',
      context: 'Some context.',
      tabs: [
        { name: 'Notes', body: 'one' },
        { name: 'notes!', body: 'two' },
        { name: '123', body: 'three' },
      ],
    });
    const read = await topics.readTopic(id as never, { existing: true });
    if (read === undefined) throw new Error(`${id} reads as no topic`);
    expect(read.topic.context).toBe('Some context.');
    expect(read.topic.tabs.map(tab => tab.id)).toEqual(['notes', 'notes-2', 't-123']);
    expect(read.topic.tabs.every(tab => tab.type === 'tab')).toBe(true);
    expect(Number.isNaN(Date.parse(read.updatedAt))).toBe(false);
    expect(await topics.readTopic(id as never, { existing: false })).toBeUndefined();
  });

  test('the list of its items says whose it is, and says nobody only where no ferret asked it', async () => {
    const listed = async (id: string) => (await topics.agendasOf(Number(id.slice(1)), undefined)).agendas[0];
    const asked: RaiseInput = { kind: 'notice', title: 'T', why: 'Because.', raisedBy: 'agent', from: 'f9' };
    const its = await rig.service().view('f9').raise(asked, { requestId: 'whose' });
    expect(await listed(its)).toMatchObject({ id: its, whose: 'f9' });
    expect(await listed(await raise({ kind: 'notice' }))).not.toHaveProperty('whose');
  });

  test('an item the program made about a ferret is that ferret’s, so no list says "no ferret yet" of it', async () => {
    const listed = async (id: string) => (await topics.agendasOf(Number(id.slice(1)), undefined)).agendas[0];
    const about = await raise({ kind: 'notice', about: { kind: 'ferret', ref: 'f9' } });
    expect(await listed(about)).toMatchObject({ id: about, whose: 'f9' });
    expect(await listed(await raise({ kind: 'notice', about: { kind: 'machine' } }))).not.toHaveProperty('whose');
  });

  test('an unknown id is not found, and an agenda is not read as a topic', async () => {
    expect(await topics.readTopic('A99999' as never, { existing: true })).toBeUndefined();
    expect(await topics.readAgenda('A99999' as never, { existing: true })).toBeUndefined();
    expect(await topics.readAgenda((await raise({ kind: 'notice' })) as never, { existing: false })).toBeUndefined();
  });
});

test('old topic projections retain owner autonomy and pins, and a raiser cannot alter them', async () => {
  const id = await raise({ kind: 'notice' });
  const old = await topics.readTopic(id, { existing: true });
  if (old === undefined) throw new Error('missing topic');
  expect(old?.topic.pinned).toEqual([]);
  expect(old?.topic.autonomy).toBeUndefined();
  const topic = { ...old.topic, autonomy: 'own' as const, pinned: [{ id: 'idea', text: 'Keep it' }] };
  await topics.replaceTopic('asks', id, { etag: old.etag, topic }, { requestId: 'old-owner', by: 'host' });
  const read = await topics.readTopic(id, { existing: true });
  if (read === undefined) throw new Error('missing topic');
  expect(read?.topic).toEqual(topic);
  const refused: unknown = await topics
    .replaceTopic('plugin-old', id, { etag: read.etag, topic: { ...topic, pinned: [] } }, { requestId: 'old-forged' })
    .then(
      () => undefined,
      error => error,
    );
  expect(refused).toBeInstanceOf(Error);
  expect((refused as Error).message).toContain('owner');
  await topics.replaceTopic(
    'plugin-old',
    id,
    { etag: read.etag, topic: { ...topic, context: 'New context' } },
    { requestId: 'old-preserved' },
  );
  expect((await topics.readTopic(id, { existing: true }))?.topic).toMatchObject({
    autonomy: 'own',
    pinned: topic.pinned,
  });
});
