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
  triageDisagreements,
  type DiscoveryOutcome,
  type PhaseFacts,
  type TrackedAssumption,
  type TriageRecord,
} from '../../../contract/index.ts';
import { clarity, triage } from './fixtures.ts';

const trackedSettled = (record: TriageRecord): readonly TrackedAssumption[] =>
  record.assumptions.map(assumption => ({ ...assumption, status: 'settled' }));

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
    // a "no" that blocks nothing is answered in the spec
    expect(routeAfterTriage(triage({ clarity: clarity({ approachKnown: false }) }))).toBe('spec');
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
  const goal = [{ text: 'the goal is not stated', blocking: true }];

  test('a partly clear Discovery with no inquiry kinds is refused; another kind goes to its spec', () => {
    const partly = { ...base, clarity: clarity({ placeKnown: false }), discovery: null };
    expect(TriageRecordSchema.safeParse(partly).success).toBe(true);
    const refused = TriageRecordSchema.safeParse({ ...partly, kind: 'find-out' });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.path).toEqual(['discovery']);
    expect(
      triageDisagreement(triage({ kind: 'find-out', clarity: clarity({ placeKnown: false }), discovery: null })),
    ).not.toBeNull();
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
    const none = TriageRecordSchema.safeParse({ ...base, clarity: vague, discovery: null, assumptions: goal });
    expect(none.success).toBe(false);
    expect(none.error?.issues[0]?.path).toEqual(['discovery']);
    expect(
      TriageRecordSchema.safeParse({ ...base, clarity: vague, discovery: ['survey'], assumptions: goal }).success,
    ).toBe(false);
    expect(
      TriageRecordSchema.safeParse({ ...base, clarity: vague, discovery: ['scoping'], assumptions: goal }).success,
    ).toBe(true);
    expect(
      TriageRecordSchema.safeParse({ ...base, clarity: vague, discovery: ['survey', 'scoping'], assumptions: goal })
        .success,
    ).toBe(true);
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
      expect(refused.error?.issues[0]?.path).toEqual(['assumptions']);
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
  const facts = { splits: false, hasProvenCheck: false, resumeTo: null, discoveryOutcome: null } as const;
  const clear = { outcome: 'clear' } as const;
  const partly = triage({ clarity: clarity({ placeKnown: false }), discovery: ['survey'] });

  test('discovery is needed exactly when the record names inquiry kinds', () => {
    expect(phaseContextOf(partly, facts).needsDiscovery).toBe(true);
    expect(phaseContextOf(triage(), facts).needsDiscovery).toBe(false);
  });

  test('it carries the kind and the spec facts', () => {
    expect(
      phaseContextOf(triage({ kind: 'act' }), { ...facts, splits: true, hasProvenCheck: true, resumeTo: 'work' }),
    ).toEqual({
      kind: 'act',
      needsDiscovery: false,
      discoveryCleared: true,
      splits: true,
      hasProvenCheck: true,
      resumeTo: 'work',
      quick: false,
    });
  });

  test('a blocking assumption keeps discovery open until it is settled; a non-blocking one does not', () => {
    const blocked = triage({
      clarity: clarity({ placeKnown: false, noBlockingUnknowns: false }),
      discovery: ['survey'],
      assumptions: [{ text: 'Need access', blocking: true }],
    });
    const ended = { ...facts, discoveryOutcome: clear };
    expect(phaseContextOf(blocked, ended).discoveryCleared).toBe(false);
    expect(
      phaseContextOf(blocked, { ...ended, assumptions: [{ text: 'Need access', blocking: true, status: 'settled' }] })
        .discoveryCleared,
    ).toBe(true);
    const soft = { ...partly, assumptions: [{ text: 'maybe', blocking: false }] };
    expect(phaseContextOf(soft, ended).discoveryCleared).toBe(true);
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
      assumptions: [{ text: 'the goal is not stated', blocking: true }],
      discovery: ['scoping'],
      risk: { level: 'low' },
      emergency: false,
    });
    expect(routeAfterTriage(vague)).toBe('scoping-with-owner');
    const context = phaseContextOf(vague, facts);
    expect(context.needsDiscovery).toBe(true);
    expect(moveTo('triage', 'spec', context).ok).toBe(false);
    expect(moveTo('triage', 'discovery', context).ok).toBe(true);
    // the second hop: Discovery has not ended, so it cannot hand over to the spec
    expect(context.discoveryCleared).toBe(false);
    const second = moveTo('discovery', 'spec', context);
    expect(second.ok ? null : second.error.code).toBe('discovery-open');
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

describe('Discovery must END before the spec: the gate is the outcome, not an empty assumption list', () => {
  const facts = { splits: false, hasProvenCheck: false, resumeTo: null, discoveryOutcome: null } as const;
  const base = { kind: 'make', size: 'small', risk: { level: 'low' }, emergency: false } as const;
  const hop = (record: TriageRecord, over: Partial<PhaseFacts> = {}) =>
    moveTo('discovery', 'spec', phaseContextOf(record, { ...facts, ...over }));
  const refusedAs = (result: ReturnType<typeof hop>) => (result.ok ? null : result.error.code);

  // P1: vague, scoping named, one blocking assumption for the unclear goal
  const p1 = TriageRecordSchema.parse({
    ...base,
    clarity: clarity({ doneCheckable: false }, true),
    discovery: ['scoping'],
    assumptions: [{ text: 'what the owner wants is not stated', blocking: true }],
  });
  // P2: partly, only question 5 is no, one blocking assumption names it
  const p2 = TriageRecordSchema.parse({
    ...base,
    clarity: clarity({ noBlockingUnknowns: false }),
    discovery: ['investigation'],
    assumptions: [{ text: 'the cause is unknown', blocking: true }],
  });
  // P3: vague through question 5 (goal unclear too)
  const p3 = TriageRecordSchema.parse({
    ...base,
    clarity: clarity({ noBlockingUnknowns: false }, true),
    discovery: ['scoping'],
    assumptions: [{ text: 'the goal is unclear', blocking: true }],
  });
  // a partly task whose only "no" is on questions 2-4: it lists no assumption at all
  const quiet = TriageRecordSchema.parse({
    ...base,
    clarity: clarity({ placeKnown: false }),
    discovery: ['survey'],
  });

  test.each([
    ['P1 (vague, doneCheckable no)', p1],
    ['P2 (partly, question 5 no)', p2],
    ['P3 (vague, question 5 no)', p3],
    ['a partly task with only questions 2-4 no and no assumption', quiet],
  ])('%s: discovery -> spec is refused until Discovery ends clear', (_name, record) => {
    expect(refusedAs(hop(record))).toBe('discovery-open');
    expect(refusedAs(hop(record, { discoveryOutcome: null }))).toBe('discovery-open');
  });

  test.each<[string, DiscoveryOutcome]>([
    ['inconclusive', { outcome: 'inconclusive', learned: 'the log was rotated', options: ['park', 'drop'] }],
    ['fanned-out', { outcome: 'fanned-out', children: ['child-1'] }],
  ])('an %s outcome keeps the spec closed, even with every assumption settled', (_name, outcome) => {
    for (const record of [p1, p2, p3, quiet]) {
      const settled = trackedSettled(record);
      expect(refusedAs(hop(record, { discoveryOutcome: outcome, assumptions: settled }))).toBe('discovery-open');
    }
  });

  test('a clear outcome with a blocking assumption still open keeps the spec closed', () => {
    for (const record of [p1, p2, p3]) {
      expect(refusedAs(hop(record, { discoveryOutcome: { outcome: 'clear' } }))).toBe('discovery-open');
    }
  });

  test('a clear outcome with every blocking assumption settled opens the spec', () => {
    for (const record of [p1, p2, p3, quiet]) {
      const result = hop(record, { discoveryOutcome: { outcome: 'clear' }, assumptions: trackedSettled(record) });
      expect(result.ok).toBe(true);
    }
  });

  test('the same gate holds on the way back: a parked task cannot resume at the spec before Discovery ends', () => {
    for (const record of [p1, p2, p3, quiet]) {
      const context = phaseContextOf(record, { ...facts, resumeTo: 'spec' });
      expect(moveTo('parked', 'spec', context).ok).toBe(false);
    }
  });

  test('a task triage sent straight to the spec is not held by an absent outcome', () => {
    const context = phaseContextOf(triage(), facts);
    expect(context.needsDiscovery).toBe(false);
    expect(moveTo('triage', 'spec', context).ok).toBe(true);
  });
});

describe('the record must name what Discovery settles (answer 5 and the assumption list agree both ways)', () => {
  const base = { kind: 'make', size: 'small', risk: { level: 'low' }, emergency: false } as const;
  const blocking = [{ text: 'x', blocking: true }];
  const soft = [{ text: 'x', blocking: false }];

  test('answer 5 = no with no blocking assumption is refused (partly, P2)', () => {
    const answers = clarity({ noBlockingUnknowns: false });
    for (const assumptions of [[], soft]) {
      const refused = TriageRecordSchema.safeParse({
        ...base,
        clarity: answers,
        discovery: ['investigation'],
        assumptions,
      });
      expect(refused.success).toBe(false);
    }
    expect(
      TriageRecordSchema.safeParse({ ...base, clarity: answers, discovery: ['investigation'], assumptions: blocking })
        .success,
    ).toBe(true);
  });

  test('answer 5 = no with no blocking assumption is refused (vague through question 5, P3)', () => {
    const answers = clarity({ noBlockingUnknowns: false }, true);
    expect(
      TriageRecordSchema.safeParse({ ...base, clarity: answers, discovery: ['scoping'], assumptions: soft }).success,
    ).toBe(false);
    expect(
      TriageRecordSchema.safeParse({ ...base, clarity: answers, discovery: ['scoping'], assumptions: blocking })
        .success,
    ).toBe(true);
  });

  test('a vague record must carry a blocking assumption for the unclear goal (P1)', () => {
    const answers = clarity({ doneCheckable: false }, true);
    for (const assumptions of [[], soft]) {
      expect(
        TriageRecordSchema.safeParse({ ...base, clarity: answers, discovery: ['scoping'], assumptions }).success,
      ).toBe(false);
    }
    expect(
      TriageRecordSchema.safeParse({ ...base, clarity: answers, discovery: ['scoping'], assumptions: blocking })
        .success,
    ).toBe(true);
  });
});

describe('triageDisagreements: each disagreement is on the field that has to change (reviewer item A10)', () => {
  test('question 5 "no" with no blocking assumption points at the answer, not at discovery', () => {
    const record = triage({ clarity: clarity({ noBlockingUnknowns: false }), discovery: ['survey'], assumptions: [] });
    const found = triageDisagreements(record);
    expect(found.map(each => each.path)).toEqual([['clarity', 'answers', 'noBlockingUnknowns']]);
    const refused = TriageRecordSchema.safeParse(record);
    expect(refused.error?.issues.map(issue => issue.path)).toEqual([['clarity', 'answers', 'noBlockingUnknowns']]);
  });

  test('a blocking assumption against a yes points at the assumption list', () => {
    const record = triage({ clarity: clarity(), discovery: null, assumptions: [{ text: 'x', blocking: true }] });
    expect(triageDisagreements(record).map(each => each.path)).toEqual([['assumptions']]);
  });

  test('a vague task with no blocking assumption points at the list; an unnamed scoping at discovery', () => {
    const vague = clarity({ doneCheckable: false }, true);
    const record = triage({ clarity: vague, discovery: null, assumptions: [] });
    expect(triageDisagreements(record).map(each => each.path)).toEqual([['discovery'], ['assumptions']]);
  });

  test('the old single sentence is the first disagreement, and a record that agrees has none', () => {
    const record = triage({ clarity: clarity({ placeKnown: false }), discovery: null });
    expect(triageDisagreement(record)).toBe(triageDisagreements(record)[0]?.message ?? null);
    expect(triageDisagreements(triage())).toEqual([]);
    expect(triageDisagreement(triage())).toBeNull();
  });
});
