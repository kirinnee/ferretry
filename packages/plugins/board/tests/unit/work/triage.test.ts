import { describe, expect, test } from 'bun:test';
import {
  CLARITY_QUESTIONS,
  TriageRecordSchema,
  WORK_KINDS,
  WorkKindSchema,
  allowedMoves,
  clarityBucket,
  depthOf,
  moveTo,
  phaseContextOf,
  routeAfterTriage,
  triageDepth,
  triageDisagreement,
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
    clarity: clarity({ approachKnown: false, noBlockingUnknowns: false }),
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
    ['ranked parameters listed twice', { ...valid, performance: { params: ['latency', 'latency'], mode: 'felt' } }],
    [
      'ranked parameters that differ only in case',
      { ...valid, performance: { params: ['Cost', 'cost '], mode: 'felt' } },
    ],
    ['an inquiry kind listed twice', { ...valid, discovery: ['survey', 'survey'] }],
  ])('refuses %s', (_name, input) => {
    expect(TriageRecordSchema.safeParse(input).success).toBe(false);
  });
});

describe('the bucket and the discovery list agree', () => {
  const base = { kind: 'make', size: 'small', assumptions: [], risk: { level: 'low' }, emergency: false };

  test('a partly clear task with no inquiry kinds is refused: it would go to Discovery with nothing to run', () => {
    const refused = TriageRecordSchema.safeParse({ ...base, clarity: clarity({ placeKnown: false }), discovery: null });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.path).toEqual(['discovery']);
    expect(triageDisagreement(triage({ clarity: clarity({ placeKnown: false }), discovery: null }))).not.toBeNull();
  });

  test('a clear task that names inquiry kinds is refused: there is nothing left to find out', () => {
    expect(TriageRecordSchema.safeParse({ ...base, clarity: clarity(), discovery: ['survey'] }).success).toBe(false);
  });

  test('partly with kinds, and clear with none, both parse', () => {
    expect(
      TriageRecordSchema.safeParse({ ...base, clarity: clarity({ placeKnown: false }), discovery: ['survey'] }).success,
    ).toBe(true);
    expect(TriageRecordSchema.safeParse({ ...base, clarity: clarity(), discovery: null }).success).toBe(true);
  });

  test('a vague task must name scoping: it cannot go straight to its spec', () => {
    const vague = clarity({ doneCheckable: false }, true);
    const none = TriageRecordSchema.safeParse({ ...base, clarity: vague, discovery: null });
    expect(none.success).toBe(false);
    expect(none.error?.issues[0]?.path).toEqual(['discovery']);
    expect(TriageRecordSchema.safeParse({ ...base, clarity: vague, discovery: ['survey'] }).success).toBe(false);
    expect(TriageRecordSchema.safeParse({ ...base, clarity: vague, discovery: ['scoping'] }).success).toBe(true);
    expect(TriageRecordSchema.safeParse({ ...base, clarity: vague, discovery: ['survey', 'scoping'] }).success).toBe(
      true,
    );
  });

  test('a blocking assumption contradicts "no blocking unknowns: yes", in every bucket', () => {
    const blocking = [{ text: 'x', blocking: true }];
    for (const [answers, discovery] of [
      [clarity(), null],
      [clarity({ placeKnown: false }), ['survey']],
      [clarity({ approachKnown: false }, true), ['survey']],
    ] as const) {
      const refused = TriageRecordSchema.safeParse({ ...base, clarity: answers, discovery, assumptions: blocking });
      expect(refused.success).toBe(false);
      expect(refused.error?.issues[0]?.path).toEqual(['discovery']);
    }
    const consistent = clarity({ noBlockingUnknowns: false }, false);
    expect(
      TriageRecordSchema.safeParse({ ...base, clarity: consistent, discovery: ['survey'], assumptions: blocking })
        .success,
    ).toBe(true);
    // a NON-blocking assumption never contradicts it
    expect(
      TriageRecordSchema.safeParse({
        ...base,
        clarity: clarity(),
        discovery: null,
        assumptions: [{ text: 'x', blocking: false }],
      }).success,
    ).toBe(true);
  });
});

describe('phaseContextOf: the one owner of the phase context', () => {
  const facts = { splits: false, hasProvenCheck: false, resumeTo: null } as const;
  const partly = triage({ clarity: clarity({ placeKnown: false }), discovery: ['survey'] });

  test('discovery is needed exactly when the record names inquiry kinds', () => {
    expect(phaseContextOf(partly, facts).needsDiscovery).toBe(true);
    expect(phaseContextOf(triage(), facts).needsDiscovery).toBe(false);
  });

  test('it carries the kind and the spec facts', () => {
    expect(phaseContextOf(triage({ kind: 'act' }), { splits: true, hasProvenCheck: true, resumeTo: 'work' })).toEqual({
      kind: 'act',
      needsDiscovery: false,
      discoveryCleared: true,
      splits: true,
      hasProvenCheck: true,
      resumeTo: 'work',
    });
  });

  test('a blocking assumption keeps discovery open until it is settled; a non-blocking one does not', () => {
    const blocked = triage({
      clarity: clarity({ placeKnown: false, noBlockingUnknowns: false }),
      discovery: ['survey'],
      assumptions: [{ text: 'Need access', blocking: true }],
    });
    expect(phaseContextOf(blocked, facts).discoveryCleared).toBe(false);
    expect(
      phaseContextOf(blocked, { ...facts, assumptions: [{ text: 'Need access', blocking: true, status: 'settled' }] })
        .discoveryCleared,
    ).toBe(true);
    const soft = { ...partly, assumptions: [{ text: 'maybe', blocking: false }] };
    expect(phaseContextOf(soft, facts).discoveryCleared).toBe(true);
  });

  test('the context it derives lets a triaged partly task enter discovery and not skip it', () => {
    const context = phaseContextOf(partly, facts);
    expect(moveTo('triage', 'discovery', context).ok).toBe(true);
    expect(moveTo('triage', 'spec', context).ok).toBe(false);
  });

  test('a vague record that passed the schema goes through scoping, never straight to its spec', () => {
    const vague = TriageRecordSchema.parse({
      kind: 'make',
      size: 'small',
      clarity: clarity({ doneCheckable: false }, true),
      discovery: ['scoping'],
      risk: { level: 'low' },
      emergency: false,
    });
    expect(routeAfterTriage(vague)).toBe('scoping-with-owner');
    const context = phaseContextOf(vague, facts);
    expect(context.needsDiscovery).toBe(true);
    expect(moveTo('triage', 'spec', context).ok).toBe(false);
    expect(moveTo('triage', 'discovery', context).ok).toBe(true);
  });

  test('triage cannot move to the spec with a blocking assumption open, even with no discovery named', () => {
    // a record built by hand, around the schema: the move guard holds on its own
    const blocked = triage({ assumptions: [{ text: 'x', blocking: true }] });
    const context = phaseContextOf(blocked, facts);
    expect(context.needsDiscovery).toBe(false);
    const refused = moveTo('triage', 'spec', context);
    expect(refused.ok ? null : refused.error.code).toBe('discovery-open');
    expect(allowedMoves('triage', context)).not.toContain('spec');
  });
});
