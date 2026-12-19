import { describe, expect, test } from 'bun:test';
import {
  type AgendaRound,
  type TopicBody,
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
    ).toEqual([{ part: 'tab', key: 'tab:a', label: 'Tab: A', before: 'x', after: 'x' }]);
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
    expect(actionText({ type: 'form', fields: [{ id: 'f', type: 'text', label: 'Your name' }] } as never)).toBe(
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
    expect(changes[6]?.after).toBe('Tasks: F1\n\nspec: Spec (docs/spec.md)');
  });

  test('a round that no longer exists is listed as removed', () => {
    const [removed] = agendaChanges(agenda({ rounds: [round('a'), round('b')] }), agenda({ rounds: [round('a')] }));
    expect(removed).toMatchObject({ key: 'round:2' });
    expect(removed?.after).toBeUndefined();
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
