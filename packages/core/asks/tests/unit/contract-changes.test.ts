import { describe, expect, test } from 'bun:test';
import {
  type AgendaRound,
  AgendaBodySchema,
  type TopicBody,
  TopicBodySchema,
  actionText,
  agendaChanges,
  blocksOf,
  changesText,
  diffBlocks,
  MAX_DIFF_CELLS,
  roundText,
  topicChanges,
} from '../../contract/v2/index.ts';

const tab = (id: string, body: string, title = id, type = 'status') => ({ id, title, type, body });
const topic = (over: Partial<TopicBody> = {}): TopicBody => ({
  title: 'T',
  premise: 'P',
  context: '',
  tabs: [tab('status', 'On track')],
  pinned: [],
  ...over,
});

describe('blocks and the diff of them', () => {
  test('a text is cut at its blank lines, and a fence keeps its own', () => {
    expect(blocksOf('one\ntwo\n\n\nthree')).toEqual(['one\ntwo', 'three']);
    expect(blocksOf('a\n\n```\nx\n\ny\n```\n\nb')).toEqual(['a', '```\nx\n\ny\n```', 'b']);
    expect(blocksOf('a\n\n~~~\nx\n```\n\ny\n~~~\nz')).toEqual(['a', '~~~\nx\n```\n\ny\n~~~\nz']);
    expect(blocksOf('')).toEqual([]);
  });

  test('marks each block same, removed or added in reading order', () => {
    expect(diffBlocks('a\n\nb\n\nc', 'a\n\nB\n\nc\n\nd')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'B' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
    expect(diffBlocks('x', '')).toEqual([{ kind: 'removed', text: 'x' }]);
    expect(diffBlocks('', 'x')).toEqual([{ kind: 'added', text: 'x' }]);
    expect(diffBlocks('a\n\nb', 'b\n\na').filter(block => block.kind === 'same')).toHaveLength(1);
  });

  test('a text too large to pair is wholly removed and wholly added', () => {
    const side = (prefix: string) =>
      Array.from({ length: Math.ceil(Math.sqrt(MAX_DIFF_CELLS)) + 1 }, (_, i) => `${prefix}${i}`).join('\n\n');
    const blocks = diffBlocks(side('a'), side('b'));
    expect(blocks.filter(block => block.kind === 'same')).toEqual([]);
    expect(blocks[0]?.kind).toBe('removed');
    expect(blocks.at(-1)?.kind).toBe('added');
  });
});

describe('what changed in a topic', () => {
  test('nothing differs, nothing is listed', () => {
    expect(topicChanges(topic(), topic())).toEqual([]);
    expect(topicChanges(topic(), topic({ goal: 'Beans.' }))).toEqual([
      { part: 'goal', key: 'goal', label: 'Goal', after: 'Beans.' },
    ]);
  });

  test('lists the title, premise, context and the tabs that moved, then the ones removed', () => {
    const before = topic({ tabs: [tab('a', 'one'), tab('b', 'two'), tab('c', 'three')] });
    const after = topic({
      title: 'T2',
      premise: 'P2',
      context: 'C',
      tabs: [tab('a', 'one!'), tab('b', 'two'), tab('d', 'four')],
    });
    expect(topicChanges(before, after)).toEqual([
      { part: 'title', key: 'title', label: 'Title', before: 'T', after: 'T2' },
      { part: 'premise', key: 'premise', label: 'Premise', before: 'P', after: 'P2' },
      { part: 'context', key: 'context', label: 'Context', before: '', after: 'C' },
      { part: 'tab', key: 'tab:a', label: 'Tab: a', before: 'one', after: 'one!' },
      { part: 'tab', key: 'tab:d', label: 'Tab: d', after: 'four' },
      { part: 'tab', key: 'tab:c', label: 'Tab: c', before: 'three' },
    ]);
  });

  test('a tab renamed with the same body is still listed, naming both titles', () => {
    expect(topicChanges(topic({ tabs: [tab('a', 'x', 'Old')] }), topic({ tabs: [tab('a', 'x', 'New')] }))).toEqual([
      { part: 'tab', key: 'tab:a', label: 'Tab: Old → New', before: 'x', after: 'x' },
    ]);
    expect(
      topicChanges(topic({ tabs: [tab('a', 'x', 'A', 'status')] }), topic({ tabs: [tab('a', 'x', 'A', 'plan')] })),
    ).toEqual([
      { part: 'tab', key: 'tab:a', label: 'Tab: A', before: 'Type: "status"\n\nx', after: 'Type: "plan"\n\nx' },
    ]);
  });
});

const round = (after: string, action: AgendaRound['action'] = { type: 'got-it' }): AgendaRound => ({ after, action });
const agenda = (over: Record<string, unknown> = {}) => ({
  title: 'A',
  topic: 'A1' as never,
  premise: 'P',
  context: '',
  whereWeAre: 'W',
  rounds: [round('after')],
  links: { tasks: [], artifacts: [] },
  ...over,
});

describe('what changed in an agenda', () => {
  const choice: AgendaRound['action'] = {
    type: 'choice',
    options: [
      { id: 'a', label: 'Ship now' },
      { id: 'b', label: 'Ship Monday' },
    ],
    recommended: 'b',
    why: 'Fridays are risky.',
  };

  test('says each kind of action in words', () => {
    expect(actionText({ type: 'got-it' })).toBe('Action: got it');
    expect(actionText({ type: 'later' })).toBe('Action: later');
    expect(actionText(choice)).toContain('choose one of Ship now, Ship Monday');
    expect(actionText(choice)).toContain('Recommended: Ship Monday. Fridays are risky.');
    expect(actionText({ ...choice, recommended: 'zz' } as never)).toContain('Recommended: zz.');
    expect(actionText({ type: 'form', fields: [{ id: 'f', type: 'text', label: 'Your name' }] } as never)).toContain(
      'Action: fill in Your name',
    );
    expect(roundText(round('then', { type: 'later' }))).toBe('then\n\nAction: later');
  });

  test('nothing differs, nothing is listed', () => {
    expect(agendaChanges(agenda(), agenda())).toEqual([]);
  });

  test('lists the words, the round that was rewritten or added, and the links', () => {
    const changes = agendaChanges(
      agenda(),
      agenda({
        title: 'B',
        premise: 'P2',
        context: 'C',
        whereWeAre: 'W2',
        rounds: [round('after2'), round('second', choice)],
        links: { tasks: ['F1'], artifacts: [{ kind: 'spec', title: 'Spec', ref: 'docs/spec.md' }] },
      }),
    );
    expect(changes.map(change => change.key)).toEqual([
      'title',
      'premise',
      'context',
      'where-we-are',
      'round:1',
      'round:2',
      'links',
    ]);
    expect(changes[5]).toMatchObject({ label: 'Round 2' });
    expect(changes[5]?.before).toBeUndefined();
    expect(changes[6]?.before).toBeUndefined();
    expect(changes[6]?.after).toBe(
      'Tasks: F1\n\nLink 1 kind: spec\n\nLink 1 title: "Spec"\n\nLink 1 ref: "docs/spec.md"',
    );
  });

  test('a round that no longer exists is listed as removed', () => {
    const [removed] = agendaChanges(agenda({ rounds: [round('a'), round('b')] }), agenda({ rounds: [round('a')] }));
    expect(removed).toMatchObject({ key: 'round:2' });
    expect(removed?.after).toBeUndefined();
  });

  const compareActions = (before: AgendaRound['action'], after: AgendaRound['action']) => {
    const changes = agendaChanges(
      AgendaBodySchema.parse(agenda({ rounds: [round('after', before)] })),
      AgendaBodySchema.parse(agenda({ rounds: [round('after', after)] })),
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]?.key).toBe('round:1');
    expect(changes[0]?.before).not.toBe(changes[0]?.after);
    expect(changesText(changes)).not.toContain('nothing changed');
    return changes[0];
  };

  test('choice detail-only rewrite reports Deploy to staging → Deploy to production', () => {
    const before = {
      ...choice,
      options: [
        { id: 'a', label: 'Ship', detail: 'Deploy to staging.' },
        { id: 'b', label: 'Wait' },
      ],
    };
    const after = {
      ...before,
      options: [{ ...before.options[0], detail: 'Deploy to production.' }, before.options[1]],
    } as typeof before;
    const change = compareActions(before, after);
    expect(change?.before).toContain('Deploy to staging.');
    expect(change?.after).toContain('Deploy to production.');
  });

  test('choice ids, labels, recommendation, reason and order are compared before display', () => {
    for (const after of [
      { ...choice, options: [{ id: 'renamed', label: 'Ship now' }, choice.options[1]] },
      { ...choice, options: [{ id: 'a', label: 'Deploy' }, choice.options[1]] },
      { ...choice, recommended: 'a' },
      { ...choice, why: 'The fix is urgent.' },
      { ...choice, options: [...choice.options].reverse() },
      { type: 'later' },
    ])
      compareActions(choice, after as AgendaRound['action']);
  });

  test('form behavior-only changes report the actual before/after values even with the same label', () => {
    const field = {
      id: 'region',
      label: 'Region',
      type: 'one' as const,
      required: true,
      name: 'Deployment region',
      options: [{ label: 'US', description: 'Staging' }, { label: 'EU' }],
      recommended: ['US'],
    };
    const before = { type: 'form' as const, fields: [field] };
    const required = compareActions(before, { ...before, fields: [{ ...field, required: false }] });
    expect(required?.before).toContain('required: yes');
    expect(required?.after).toContain('required: no');
    for (const afterField of [
      { ...field, id: 'location' },
      { ...field, label: 'Location' },
      { ...field, name: 'Where to deploy' },
      { ...field, type: 'many' },
      { ...field, required: undefined },
      { ...field, options: [{ label: 'USA' }, { label: 'EU' }], recommended: ['USA'] },
      { ...field, options: [{ label: 'US', description: 'Production' }, { label: 'EU' }] },
      { ...field, recommended: ['EU'] },
      { ...field, options: [...field.options].reverse() },
    ])
      compareActions(before, { type: 'form', fields: [afterField] } as AgendaRound['action']);
  });

  test('object key order and the frozen reply never count as a rewrite of round words', () => {
    const before = agenda({
      rounds: [round('after', { type: 'form', fields: [{ id: 'f', label: 'Name', type: 'text' }] })],
    });
    const after = agenda({
      rounds: [
        {
          after: 'after',
          action: { fields: [{ type: 'text', label: 'Name', id: 'f' }], type: 'form' },
          reply: { at: '2026-12-18T00:00:00.000Z', by: 'host', answer: { effect: 'done' } },
        },
      ],
    });
    expect(agendaChanges(before, after as typeof before)).toEqual([]);
  });
});

describe('structured fields and order are compared before they are drawn', () => {
  /** Both sides through the write-body schema, then the text the CLI prints. */
  const agendaText = (before: unknown, after: unknown): string =>
    changesText(
      agendaChanges(
        AgendaBodySchema.parse(agenda({ links: { tasks: [], artifacts: [before] } })),
        AgendaBodySchema.parse(agenda({ links: { tasks: [], artifacts: [after] } })),
      ),
    );
  const topicText = (before: ReturnType<typeof tab>[], after: ReturnType<typeof tab>[]): string =>
    changesText(
      topicChanges(TopicBodySchema.parse(topic({ tabs: before })), TopicBodySchema.parse(topic({ tabs: after }))),
    );
  const status = tab('status', 'On track', 'Status');
  const decisions = tab('decisions', 'None yet', 'Decisions');

  test('a link whose title and ref split differently reports both, each before and after', () => {
    expect(
      agendaText(
        { kind: 'plan', title: 'Plan (revision 2', ref: 'docs/new.md' },
        { kind: 'plan', title: 'Plan', ref: 'revision 2 (docs/new.md' },
      ),
    ).toBe(
      [
        '## Links',
        '- Link 1 title: "Plan (revision 2"',
        '- Link 1 ref: "docs/new.md"',
        '+ Link 1 title: "Plan"',
        '+ Link 1 ref: "revision 2 (docs/new.md"',
        '  (1 unchanged block)',
      ].join('\n\n'),
    );
  });

  test('a tab whose type changed reports the type before and after', () => {
    expect(topicText([status], [{ ...status, type: 'history' }])).toBe(
      '## Tab: Status\n\n- Type: "status"\n\n+ Type: "history"\n\n  (1 unchanged block)',
    );
  });

  test('tabs that swapped places each say where they moved from and to', () => {
    expect(topicText([status, decisions], [decisions, status])).toBe(
      [
        '## Tab: Decisions (moved from 2 to 1)',
        '  (1 unchanged block)',
        '## Tab: Status (moved from 1 to 2)',
        '  (1 unchanged block)',
      ].join('\n\n'),
    );
  });
});

describe('the plain text', () => {
  test('says nothing changed', () => {
    expect(changesText([])).toBe('nothing changed');
  });

  test('prints a heading per part, only the blocks that moved and a count of the rest', () => {
    const text = changesText([
      { part: 'tab', key: 'tab:a', label: 'Tab: A', before: 'keep\n\nold line\nsecond', after: 'keep\n\nnew' },
      { part: 'tab', key: 'tab:b', label: 'Tab: B', after: 'fresh' },
      { part: 'tab', key: 'tab:c', label: 'Tab: C', before: 'gone' },
      { part: 'tab', key: 'tab:d', label: 'Tab: D', before: 'x\n\ny', after: 'x\n\ny\n\n\n```\n\n```' },
    ]);
    expect(text).toContain('## Tab: A\n\n- old line\n- second\n\n+ new\n\n  (1 unchanged block)');
    expect(text).toContain('## Tab: B (new)\n\n+ fresh');
    expect(text).toContain('## Tab: C (removed)\n\n- gone');
    expect(text).toContain('(2 unchanged blocks)');
  });

  test('a blank line inside a changed block keeps its mark', () => {
    expect(changesText([{ part: 'tab', key: 'tab:a', label: 'T', after: '```\na\n\nb\n```' }])).toBe(
      '## T (new)\n\n+ ```\n+ a\n+\n+ b\n+ ```',
    );
  });
});
