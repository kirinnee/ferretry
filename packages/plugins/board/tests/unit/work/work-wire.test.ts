import { describe, expect, test } from 'bun:test';
import { CardSchema, CardViewSchema, MAX_WORK_SPEC_BYTES, WorkBlockSchema, topicKey } from '../../../contract/index.ts';
import { NOW, boardTask } from '../../support/board.ts';
import { TOPIC, workBlock, workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

describe('a task with no work block (stored before it existed)', () => {
  test('parses as it is, and gains no work block', () => {
    const parsed = CardSchema.parse(boardTask());
    expect(parsed.work).toBeUndefined();
    expect('work' in parsed).toBe(false);
  });
});

describe('the work block', () => {
  test('keeps every field it is given', () => {
    const work = workBlock({
      stage: 'spec',
      triage: triage(),
      discovery: {
        outcome: { outcome: 'clear' },
        assumptions: [{ text: 'the API is stable', blocking: false, status: 'settled' }],
      },
      spec: { version: 2, markdown: '## Goal\nx', approved: { via: 'owner', by: 'owner', at: NOW } },
      priority: 'high',
      emergency: false,
      deadline: NOW,
      topic: TOPIC,
      milestones: { builtAt: NOW },
      resumeTo: 'spec',
    });
    expect(CardSchema.parse(workTask(work)).work).toEqual(work);
  });

  test('a minimal block is kind and stage alone', () => {
    expect(WorkBlockSchema.parse({ kind: 'find-out', stage: 'triage' })).toEqual({ kind: 'find-out', stage: 'triage' });
  });

  test.each([
    ['an unknown stage', { kind: 'make', stage: 'review' }],
    ['an unknown kind', { kind: 'bug', stage: 'work' }],
    ['an unknown key', { kind: 'make', stage: 'work', lane: 'doing' }],
    ['an unknown priority', { kind: 'make', stage: 'work', priority: 'asap' }],
    ['a topic that is not an ask', { kind: 'make', stage: 'work', topic: { ferret: 'lead', id: 'F1' } }],
    ['a spec version of zero', { kind: 'make', stage: 'spec', spec: { version: 0, markdown: 'x' } }],
    ['a deadline that is not an instant', { kind: 'make', stage: 'work', deadline: 'soon' }],
    [
      'an owner approval with no name',
      { kind: 'make', stage: 'spec', spec: { version: 1, markdown: 'x', approved: { via: 'owner', at: NOW } } },
    ],
    [
      'a triage record that disagrees with itself',
      { kind: 'make', stage: 'triage', triage: { ...triage(), discovery: ['survey'] } },
    ],
  ])('refuses %s', (_name, work) => {
    expect(WorkBlockSchema.safeParse(work).success).toBe(false);
  });

  test('an approval by rule needs no name', () => {
    const work = {
      kind: 'make',
      stage: 'spec',
      spec: { version: 1, markdown: 'x', approved: { via: 'none', at: NOW } },
    };
    expect(WorkBlockSchema.safeParse(work).success).toBe(true);
  });

  test('a spec is capped in bytes, not characters', () => {
    const fits = 'a'.repeat(MAX_WORK_SPEC_BYTES);
    const tooBig = 'é'.repeat(MAX_WORK_SPEC_BYTES / 2 + 1);
    const spec = (markdown: string) => ({ kind: 'make', stage: 'spec', spec: { version: 1, markdown } });
    expect(WorkBlockSchema.safeParse(spec(fits)).success).toBe(true);
    expect(WorkBlockSchema.safeParse(spec(tooBig)).success).toBe(false);
  });

  test('a stored task whose block does not parse is refused whole, never half-read', () => {
    expect(CardSchema.safeParse({ ...boardTask(), work: { kind: 'make', stage: 'nowhere' } }).success).toBe(false);
  });
});

describe('topicKey', () => {
  test('is the ask key the topic column indexes', () => {
    expect(topicKey(TOPIC)).toBe('lead/A7');
  });
});

describe('the view', () => {
  const view = (extra: object) => ({
    ...boardTask(),
    lastTouchedAt: null,
    touchedBy: null,
    activity: 'idle',
    rollup: {
      children: 0,
      byCategory: { backlog: 0, active: 0, review: 0, shipped: 0, verify: 0, closed: 0 },
      active: 0,
      lastTouchedAt: null,
    },
    suggestedLane: null,
    openAsks: [],
    blockedBy: [],
    blocks: [],
    shippedIn: null,
    ...extra,
  });

  test('reads without the Work facts (a daemon older than them)', () => {
    expect(CardViewSchema.safeParse(view({})).success).toBe(true);
  });

  test('carries the lane, the badges and the topic', () => {
    const parsed = CardViewSchema.parse(view({ lane: 'ready', badges: ['blocked'], effectiveTopic: TOPIC }));
    expect([parsed.lane, parsed.badges, parsed.effectiveTopic]).toEqual(['ready', ['blocked'], TOPIC]);
  });

  test('refuses a lane that is not one of the nine', () => {
    expect(CardViewSchema.safeParse(view({ lane: 'todo' })).success).toBe(false);
  });
});
