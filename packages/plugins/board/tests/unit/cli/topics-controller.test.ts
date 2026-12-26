import { describe, expect, test } from 'bun:test';
import type { AgendaCreate } from '@ferretry/core-asks/contract/v2';
import { splitAgendaTitle, type TopicTreeResponse } from '../../../contract/index.ts';
import { CliInputError } from '../../../cli/lib/errors.ts';
import { type TopicsGateway, TopicsController } from '../../../cli/lib/topics-controller.ts';
import { renderDecisions, renderMove, renderTopicTasks } from '../../../cli/lib/topics-render.ts';

const tree = (over: Partial<TopicTreeResponse> = {}): TopicTreeResponse => ({
  topic: { id: 'A1', title: 'Big topic', state: 'open', lead: 'lead' },
  top: ['F1', 'F2'],
  tasks: [],
  lanes: { doing: 1, spec: 1 },
  counts: { total: 2, open: 2, closed: 0 },
  todo: [
    {
      id: 'F1',
      title: 'First',
      stage: 'work',
      lane: 'doing',
      who: 'helper',
      waits: [{ kind: 'build-after', on: 'F9' }, { kind: 'decision', note: 'which?' }, { kind: 'access' }],
    },
    { id: 'F2', title: 'Second', stage: null, lane: 'new', who: null, waits: [] },
  ],
  truncated: false,
  ...over,
});

const rig = (over: { tree?: TopicTreeResponse; open?: string[] } = {}) => {
  const out: string[] = [];
  const raised: { body: AgendaCreate; requestId: string }[] = [];
  const moved: unknown[] = [];
  const gateway: TopicsGateway = {
    tree: async () => over.tree ?? tree(),
    move: async (topic, request) => {
      moved.push([topic, request]);
      return { from: topic, to: request.to, moved: [...request.tasks], already: [] };
    },
    decisions: async topic => ({ decisions: [], ...(topic === undefined ? {} : { topic }) }),
    topicWords: async () => ({ title: 'Big topic', premise: 'why it exists' }),
    openAgendaTitles: async () => over.open ?? [],
    raiseAgenda: async (body, requestId) => {
      raised.push({ body, requestId });
      return { id: 'A5' };
    },
  };
  return {
    controller: new TopicsController(gateway, { success: message => void out.push(message) }, 'fy'),
    out,
    raised,
    moved,
  };
};
const refusal = async (work: Promise<unknown>): Promise<string> =>
  await work.then(
    () => 'no refusal',
    (error: Error) => (error instanceof CliInputError ? error.message : `defect: ${error.message}`),
  );

describe('fy topic tasks', () => {
  test('prints the counts, the lanes and the live to-do list; --json prints the answer', async () => {
    const { controller, out } = rig();
    await controller.tasks('#t1', false);
    expect(out[0]).toContain('#T1 Big topic · lead lead');
    expect(out[0]).toContain('2 open · 0 closed · 2 in all');
    expect(out[0]).toContain('&F1 [work] First — helper  waits: build-after &F9, which?, access');
    expect(out[0]).toContain('&F2 [new] Second');
    await controller.tasks('T1', true);
    expect(JSON.parse(out[1]!).top).toEqual(['F1', 'F2']);
    expect(await refusal(controller.tasks('topic', false))).toContain('"topic" is no topic: write it like T12');
  });

  test('says when nothing is open, when the topic is archived and when the list was cut', () => {
    const text = renderTopicTasks(
      tree({ topic: { id: 'A1', title: 'T', state: 'archived' }, todo: [], lanes: {}, truncated: true }),
    );
    expect(text).toContain('#T1 T (archived)');
    expect(text).toContain('lanes: none');
    expect(text).toContain('nothing open');
    expect(text).toContain('(cut:');
  });
});

describe('fy board decisions', () => {
  test('ranks them, naming the agenda each is asked in, and the tasks it frees', () => {
    const text = renderDecisions({
      decisions: [
        {
          key: 'ask:A5',
          kind: 'decision',
          ask: { id: 'A5', title: 'Pick one', topic: 'A1', urgency: 1 },
          blocked: ['F1'],
          frees: ['F1', 'F2'],
          weight: 4,
        },
        { key: 'F3:approval', kind: 'approval', ask: null, blocked: ['F3'], frees: ['F3'], weight: 2 },
      ],
    });
    expect(text).toBe(
      '1. ^A5 Pick one\n   frees 2 (weight 4): &F1 &F2\n2. approval, asked nowhere yet\n   frees 1 (weight 2): &F3',
    );
  });

  test('says when there are none, on a topic or not', async () => {
    const { controller, out } = rig();
    await controller.decisions(undefined, false);
    await controller.decisions('T1', false);
    await controller.decisions('T1', true);
    expect(out).toEqual([
      'no owner decisions are open',
      'no owner decisions are open on #T1',
      JSON.stringify({ decisions: [], topic: 'A1' }, null, 2),
    ]);
    expect(await refusal(controller.decisions('nope', false))).toContain('--topic: "nope" is no topic');
  });
});

describe('fy topic split', () => {
  test('raises ONE agenda: the title, the tasks that would move, Split / Not now and a recommendation', async () => {
    const { controller, raised, out } = rig();
    await controller.split('T1', ['&F1', 'f2', 'F1'], {
      title: 'Small topic',
      why: 'It has grown two themes.',
      json: false,
    });
    expect(raised).toHaveLength(1);
    const { agenda, urgency, newItem } = raised[0]!.body;
    expect(newItem?.reason).toBe('split of #T1 into “Small topic”');
    expect(urgency).toBe(1);
    expect(agenda.title).toBe(splitAgendaTitle('Big topic', 'Small topic'));
    expect(String(agenda.topic)).toBe('A1');
    expect(agenda.links.tasks).toEqual(['F1', 'F2']);
    expect(agenda.rounds[0]!.action).toMatchObject({
      type: 'choice',
      recommended: 'split',
      why: 'It has grown two themes.',
    });
    expect((agenda.rounds[0]!.action as { options: { id: string }[] }).options.map(option => option.id)).toEqual([
      'split',
      'not-now',
    ]);
    expect(agenda.whereWeAre).toContain('2 tasks are open');
    expect(out[0]).toContain('asked the owner (^A5)');
    expect(out[0]).toContain('fy topic move T1 &F1 &F2 --to <new topic> --agenda A5');
    await rig().controller.split('T1', ['F1'], { title: 'Small topic', why: 'x', json: true });
  });

  test('prints JSON when asked', async () => {
    const { controller, out } = rig();
    await controller.split('T1', ['F1'], { title: 'Small topic', why: 'x', json: true });
    expect(JSON.parse(out[0]!)).toEqual({
      agenda: 'A5',
      title: splitAgendaTitle('Big topic', 'Small topic'),
      tasks: ['F1'],
    });
  });

  test('asks the owner once: the same suggestion still open is not raised again', async () => {
    const { controller, raised, out } = rig({ open: [splitAgendaTitle('Big topic', 'Small topic')] });
    await controller.split('T1', ['F1'], { title: 'Small topic', why: 'x', json: false });
    expect(raised).toEqual([]);
    expect(out[0]).toContain('already asked');
  });

  test('refuses before it asks: no tasks, no title, no reason, a task that is not a top task, a suggestion the daemon would refuse', async () => {
    const { controller, raised } = rig();
    const words = { title: 'Small topic', why: 'x', json: false };
    expect(await refusal(controller.split('T1', [], words))).toContain('name the top tasks');
    expect(await refusal(controller.split('T1', ['F1'], { ...words, title: undefined }))).toContain('--title');
    expect(await refusal(controller.split('T1', ['F1'], { ...words, title: '  ' }))).toContain('--title');
    expect(await refusal(controller.split('T1', ['F1'], { ...words, why: undefined }))).toContain('--why');
    expect(await refusal(controller.split('T1', ['F1'], { ...words, why: ' ' }))).toContain('--why');
    expect(await refusal(controller.split('T1', ['F7'], words))).toContain('&F7 is not a top task of #T1');
    expect(await refusal(controller.split('T1', ['nonsense'], words))).toContain('expected a task id');
    expect(await refusal(controller.split('T1', ['F1'], { ...words, why: 'x'.repeat(3000) }))).toContain('not usable');
    expect(raised).toEqual([]);
  });
});

describe('fy topic move', () => {
  test('moves the tasks to --to, naming the agenda when a ferret does it', async () => {
    const { controller, moved, out } = rig();
    await controller.move('T1', ['F1', 'F2'], { to: 't2', agenda: 'A5', json: false });
    await controller.move('T1', ['F1'], { to: 'T2', agenda: undefined, json: true });
    expect(moved).toEqual([
      ['A1', { to: 'A2', tasks: ['F1', 'F2'], agenda: 'A5' }],
      ['A1', { to: 'A2', tasks: ['F1'] }],
    ]);
    expect(out[0]).toBe('moved &F1 &F2 from #T1 to #T2');
    expect(JSON.parse(out[1]!).moved).toEqual(['F1']);
    expect(await refusal(controller.move('T1', ['F1'], { to: undefined, agenda: undefined, json: false }))).toContain(
      '--to T13',
    );
  });

  test('says what was already there', () => {
    expect(renderMove({ from: 'A1', to: 'A2', moved: [], already: ['F1'] })).toBe(
      'moved nothing from #T1 to #T2\nalready there: &F1',
    );
  });
});

describe('how a board verb names a topic', () => {
  test('takes T1 and "#T1", and with no topic is an error with the cure that asks and moves nothing', async () => {
    const { controller, moved } = rig();
    await controller.move('T1', ['F1'], { to: '#T2', agenda: undefined, json: true });
    expect(moved).toEqual([['A1', { to: 'A2', tasks: ['F1'] }]]);
    moved.length = 0;
    const cure = 'no topic is named: write it like T12, without the sign';
    expect(await refusal(controller.move('', [], { to: 'T2', agenda: undefined, json: false }))).toContain(cure);
    expect(await refusal(controller.split('', [], { title: 'x', why: 'y', json: false }))).toContain(cure);
    expect(await refusal(controller.tasks('', false))).toContain(cure);
    expect(moved).toEqual([]);
  });
});
