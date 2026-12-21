import { describe, expect, test } from 'bun:test';
import {
  CardSchema,
  CardViewSchema,
  addAssumptions,
  DISCOVERY_ROOM,
  MAX_ASSUMPTION_TEXT,
  MAX_ASSUMPTIONS,
  MAX_TRIAGE_ASSUMPTIONS,
  MAX_WORK_SPEC_BYTES,
  TriageRecordSchema,
  WorkBlockSchema,
  trackAssumptions,
  topicKey,
  workSpecOf,
} from '../../../contract/index.ts';
import { NOW, boardTask } from '../../support/board.ts';
import { TOPIC, workBlock, workTask } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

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
      spec: workSpecOf({ version: 2, markdown: '## Goal\nx', approved: { via: 'owner', by: 'owner', at: NOW } }),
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
    ['a spec version of zero', { kind: 'make', stage: 'spec', spec: { version: 0, bytes: 1, markdown: 'x' } }],
    ['a deadline that is not an instant', { kind: 'make', stage: 'work', deadline: 'soon' }],
    [
      'an owner approval with no name',
      {
        kind: 'make',
        stage: 'spec',
        spec: { version: 1, bytes: 1, markdown: 'x', approved: { via: 'owner', at: NOW } },
      },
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
      spec: { version: 1, bytes: 1, markdown: 'x', approved: { via: 'none', at: NOW } },
    };
    expect(WorkBlockSchema.safeParse(work).success).toBe(true);
  });

  test('a spec is capped in bytes, not characters', () => {
    const fits = 'a'.repeat(MAX_WORK_SPEC_BYTES);
    const tooBig = 'é'.repeat(MAX_WORK_SPEC_BYTES / 2 + 1);
    const spec = (markdown: string) => ({ kind: 'make', stage: 'spec', spec: workSpecOf({ version: 1, markdown }) });
    expect(WorkBlockSchema.safeParse(spec(fits)).success).toBe(true);
    expect(WorkBlockSchema.safeParse(spec(tooBig)).success).toBe(false);
  });

  test('a stored task whose block does not parse is refused whole, never half-read', () => {
    expect(CardSchema.safeParse({ ...boardTask(), work: { kind: 'make', stage: 'nowhere' } }).success).toBe(false);
  });
});

describe('a stored Work block needs the old kind feature and an F id', () => {
  test.each([
    ['a bug', 'B1', 'bug'],
    ['an infra task', 'I1', 'infra'],
    ['a chore', 'C1', 'chore'],
  ] as const)('refuses %s that carries a block', (_name, id, kind) => {
    expect(CardSchema.safeParse(workTask({}, { id, kind })).success).toBe(false);
  });

  test('keeps a feature with an F id, and a legacy bug with no block', () => {
    expect(CardSchema.safeParse(workTask({}, { id: 'F1', kind: 'feature' })).success).toBe(true);
    expect(CardSchema.safeParse(boardTask({ id: 'B1', kind: 'bug' })).success).toBe(true);
  });

  test('refuses a feature kind under another prefix, as before', () => {
    expect(CardSchema.safeParse(workTask({}, { id: 'B1', kind: 'feature' })).success).toBe(false);
  });
});

describe('a spec in the block', () => {
  test('names the size of its own text, and a summary alone is valid', () => {
    expect(WorkBlockSchema.safeParse({ kind: 'make', stage: 'spec', spec: { version: 1, bytes: 2 } }).success).toBe(
      true,
    );
    expect(
      WorkBlockSchema.safeParse({ kind: 'make', stage: 'spec', spec: { version: 1, bytes: 9, markdown: 'abc' } })
        .success,
    ).toBe(false);
  });
});

describe('a live proof', () => {
  const proof = { via: 'watch', since: NOW } as const;

  test('is valid on a built task only', () => {
    expect(WorkBlockSchema.safeParse({ kind: 'make', stage: 'built', proof }).success).toBe(true);
    expect(WorkBlockSchema.safeParse({ kind: 'make', stage: 'work', proof }).success).toBe(false);
  });
});

describe('the assumptions limits: triage 48, storage 64, so Discovery always has room', () => {
  const assumptions = (count: number, from = 0) =>
    Array.from({ length: count }, (_, n) => ({ text: `assumption ${n + from}`, blocking: false }));
  const partly = (count: number) =>
    triage({
      clarity: clarity({ approachKnown: false }),
      discovery: ['survey'],
      assumptions: assumptions(count),
    });
  const tracked = (list: ReturnType<typeof assumptions>) => {
    const result = trackAssumptions(list);
    if (!result.ok) throw new Error(result.error.reason);
    return result.value;
  };
  const stored = (list: readonly unknown[], record: unknown = partly(MAX_TRIAGE_ASSUMPTIONS)) =>
    WorkBlockSchema.safeParse({
      kind: 'make',
      stage: 'discovery',
      triage: record,
      discovery: { outcome: null, assumptions: list },
    }).success;

  test('the limits leave Discovery sixteen places after a full triage', () => {
    expect(MAX_TRIAGE_ASSUMPTIONS).toBe(48);
    expect(MAX_ASSUMPTIONS).toBe(64);
    expect(DISCOVERY_ROOM).toBe(16);
  });

  test('a full triage parses, is tracked whole, and what Discovery finds is added and stored with it', () => {
    const record = TriageRecordSchema.parse(partly(MAX_TRIAGE_ASSUMPTIONS));
    const started = tracked(record.assumptions);
    const added = addAssumptions(started, assumptions(DISCOVERY_ROOM, 100));

    expect(started).toHaveLength(MAX_TRIAGE_ASSUMPTIONS);
    expect(added.ok && added.value).toHaveLength(MAX_ASSUMPTIONS);
    expect(stored(added.ok ? added.value : [], record)).toBe(true);
  });

  test('one distinct assumption Discovery finds fits after a full triage', () => {
    const record = TriageRecordSchema.parse(partly(MAX_TRIAGE_ASSUMPTIONS));
    const added = addAssumptions(tracked(record.assumptions), [{ text: 'a new thing found', blocking: true }]);

    expect(added.ok && added.value.at(-1)).toEqual({ text: 'a new thing found', blocking: true, status: 'open' });
    expect(stored(added.ok ? added.value : [], record)).toBe(true);
  });

  test('a triage over 48 is refused, and so is an assumption longer than the text limit', () => {
    expect(TriageRecordSchema.safeParse(partly(MAX_TRIAGE_ASSUMPTIONS + 1)).success).toBe(false);
    expect(
      TriageRecordSchema.safeParse(
        triage({ assumptions: [{ text: 'x'.repeat(MAX_ASSUMPTION_TEXT + 1), blocking: false }] }),
      ).success,
    ).toBe(false);
    expect(
      TriageRecordSchema.safeParse(
        triage({ assumptions: [{ text: 'x'.repeat(MAX_ASSUMPTION_TEXT), blocking: false }] }),
      ).success,
    ).toBe(true);
  });

  test('tracking more than storage holds is a typed refusal, never a throw and never a cut', () => {
    const refused = trackAssumptions(assumptions(MAX_ASSUMPTIONS + 1));

    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.error).toMatchObject({ code: 'too-many', limit: MAX_ASSUMPTIONS, count: 65 });
    expect(trackAssumptions(assumptions(MAX_ASSUMPTIONS)).ok).toBe(true);
  });

  test('adding past the storage limit is refused whole, and an assumption already tracked is not added twice', () => {
    const full = tracked(assumptions(MAX_ASSUMPTIONS));
    const over = addAssumptions(full, [{ text: 'one more', blocking: false }]);
    const again = addAssumptions(full, assumptions(1));

    expect(over.ok).toBe(false);
    expect(!over.ok && over.error.count).toBe(MAX_ASSUMPTIONS + 1);
    expect(again.ok && again.value).toHaveLength(MAX_ASSUMPTIONS);
  });

  test('storage refuses a tracked list over the limit', () => {
    const over = [...tracked(assumptions(MAX_ASSUMPTIONS)), { text: 'one more', blocking: false, status: 'open' }];
    expect(stored(over, partly(1))).toBe(false);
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

describe('what a change of mind and a crossed bound leave on the block', () => {
  test('a spec records a crossed bound, and says nothing when there is none', () => {
    expect(workSpecOf({ version: 2, markdown: 'x', boundCrossed: true })).toMatchObject({ boundCrossed: true });
    expect('boundCrossed' in workSpecOf({ version: 2, markdown: 'x' })).toBe(false);
    expect(
      WorkBlockSchema.parse(workBlock({ spec: workSpecOf({ version: 2, markdown: 'x', boundCrossed: true }) })),
    ).toBeDefined();
  });
  test('the old version’s build and proof are kept as history, by version', () => {
    const earlier = [{ version: 1, builtAt: NOW, provenAt: NOW }, { version: 2 }];
    expect(WorkBlockSchema.parse(workBlock({ milestones: { earlier } })).milestones?.earlier).toEqual(earlier);
    expect(WorkBlockSchema.safeParse(workBlock({ milestones: { earlier: [{ builtAt: NOW }] } as never })).success).toBe(
      false,
    );
    expect(
      WorkBlockSchema.safeParse(
        workBlock({ milestones: { earlier: Array.from({ length: 21 }, (_, at) => ({ version: at + 1 })) } }),
      ).success,
    ).toBe(false);
  });
});
