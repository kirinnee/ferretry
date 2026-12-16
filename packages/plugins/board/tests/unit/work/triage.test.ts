import { describe, expect, test } from 'bun:test';
import {
  CLARITY_QUESTIONS,
  TriageRecordSchema,
  WORK_KINDS,
  WorkKindSchema,
  clarityBucket,
  depthOf,
  routeAfterTriage,
  triageDepth,
} from '../../../contract/index.ts';
import { clarity, triage } from './fixtures.ts';

describe('the work kinds', () => {
  test('there are exactly four, and the old task kinds are not among them', () => {
    expect(WORK_KINDS).toEqual(['find-out', 'make', 'act', 'watch']);
    expect(WorkKindSchema.safeParse('bug').success).toBe(false);
    expect(WorkKindSchema.safeParse('make').success).toBe(true);
  });
});

describe('clarityBucket', () => {
  test('six fixed questions', () => {
    expect(Object.keys(CLARITY_QUESTIONS)).toHaveLength(6);
  });

  test('all yes is clear, whatever the goal flag says', () => {
    expect(clarityBucket(clarity())).toBe('clear');
    expect(clarityBucket(clarity({}, true))).toBe('clear');
  });

  test('done not checkable or a blocking unknown is vague only when the goal itself is unclear', () => {
    expect(clarityBucket(clarity({ doneCheckable: false }, true))).toBe('vague');
    expect(clarityBucket(clarity({ noBlockingUnknowns: false }, true))).toBe('vague');
    expect(clarityBucket(clarity({ doneCheckable: false }, false))).toBe('partly');
    expect(clarityBucket(clarity({ noBlockingUnknowns: false }, false))).toBe('partly');
  });

  test.each(['placeKnown', 'approachKnown', 'inputsReachable', 'easyToUndo'] as const)(
    'a no on %s alone is partly, even with an unclear goal',
    question => {
      expect(clarityBucket(clarity({ [question]: false }, false))).toBe('partly');
      expect(clarityBucket(clarity({ [question]: false }, true))).toBe('partly');
    },
  );

  test('every answer no with an unclear goal is vague', () => {
    const none = clarity(
      {
        doneCheckable: false,
        placeKnown: false,
        approachKnown: false,
        inputsReachable: false,
        noBlockingUnknowns: false,
        easyToUndo: false,
      },
      true,
    );
    expect(clarityBucket(none)).toBe('vague');
  });
});

describe('depthOf', () => {
  test('a tiny, clear, low-risk task needs the minimal spec', () => {
    expect(depthOf('tiny', 'clear', 'low')).toBe('minimal');
  });

  test('size sets the base', () => {
    expect(depthOf('small', 'clear', 'low')).toBe('standard');
    expect(depthOf('medium', 'clear', 'low')).toBe('standard');
    expect(depthOf('large', 'clear', 'low')).toBe('full');
  });

  test('an unclear task goes one step deeper, capped at full', () => {
    expect(depthOf('tiny', 'partly', 'low')).toBe('standard');
    expect(depthOf('tiny', 'vague', 'low')).toBe('standard');
    expect(depthOf('medium', 'partly', 'low')).toBe('full');
    expect(depthOf('large', 'vague', 'low')).toBe('full');
  });

  test('risk outranks size: a tiny clear change is still full at high risk, standard at medium', () => {
    expect(depthOf('tiny', 'clear', 'high')).toBe('full');
    expect(depthOf('tiny', 'clear', 'medium')).toBe('standard');
    expect(depthOf('large', 'clear', 'medium')).toBe('full');
  });

  test('triageDepth reads the record', () => {
    expect(triageDepth(triage({ size: 'tiny' }))).toBe('minimal');
    expect(triageDepth(triage({ size: 'tiny', risk: { level: 'high', tags: ['security'] } }))).toBe('full');
    expect(triageDepth(triage({ size: 'tiny', clarity: clarity({ placeKnown: false }) }))).toBe('standard');
  });
});

describe('routeAfterTriage', () => {
  test('clear goes to the spec', () => {
    expect(routeAfterTriage(triage())).toBe('spec');
  });

  test('partly goes to discovery', () => {
    expect(routeAfterTriage(triage({ clarity: clarity({ approachKnown: false }) }))).toBe('discovery');
    expect(routeAfterTriage(triage({ clarity: clarity({ approachKnown: false }), discovery: ['investigation'] }))).toBe(
      'discovery',
    );
  });

  test('vague goes to scoping with the owner', () => {
    expect(routeAfterTriage(triage({ clarity: clarity({ doneCheckable: false }, true) }))).toBe('scoping-with-owner');
  });

  test('an emergency mitigates first, whatever the clarity', () => {
    expect(routeAfterTriage(triage({ emergency: true }))).toBe('mitigate-first');
    expect(routeAfterTriage(triage({ emergency: true, clarity: clarity({ doneCheckable: false }, true) }))).toBe(
      'mitigate-first',
    );
  });

  test('a clear task is not sent to discovery just because kinds were listed', () => {
    expect(routeAfterTriage(triage({ discovery: ['survey'] }))).toBe('spec');
  });
});

describe('the triage record', () => {
  const valid = {
    kind: 'find-out',
    size: 'medium',
    clarity: clarity(),
    assumptions: [{ text: 'the API is stable', blocking: true }],
    discovery: ['survey', 'risk-review'],
    risk: { level: 'medium', tags: ['data', 'multi-repo'] },
    performance: { params: ['latency', 'throughput', 'cost'], mode: 'felt' },
    emergency: false,
  };

  test('a full record parses', () => {
    expect(TriageRecordSchema.safeParse(valid).success).toBe(true);
  });

  test('the optional parts may be left out and default', () => {
    const parsed = TriageRecordSchema.parse({
      kind: 'make',
      size: 'tiny',
      clarity: clarity(),
      discovery: null,
      risk: { level: 'low' },
      emergency: false,
    });
    expect(parsed.assumptions).toEqual([]);
    expect(parsed.risk.tags).toEqual([]);
    expect(parsed.performance).toBeUndefined();
  });

  test.each([
    ['an unknown size', { ...valid, size: 'huge' }],
    ['an unknown risk tag', { ...valid, risk: { level: 'low', tags: ['fun'] } }],
    ['an empty discovery list (use null)', { ...valid, discovery: [] }],
    ['an unknown inquiry kind', { ...valid, discovery: ['research'] }],
    ['performance with no parameters', { ...valid, performance: { params: [], mode: 'felt' } }],
    ['a performance mode that is not absolute or felt', { ...valid, performance: { params: ['a'], mode: 'fast' } }],
    ['a missing emergency flag', { ...valid, emergency: undefined }],
    ['a checklist missing a question', { ...valid, clarity: { answers: { doneCheckable: true }, goalUnclear: false } }],
    ['an extra key', { ...valid, bucket: 'clear' }],
  ])('refuses %s', (_name, input) => {
    expect(TriageRecordSchema.safeParse(input).success).toBe(false);
  });
});
