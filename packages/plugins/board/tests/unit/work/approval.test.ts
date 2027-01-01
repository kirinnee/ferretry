import { describe, expect, test } from 'bun:test';
import { ApprovalInputSchema, whoApproves, type ApprovalInput } from '../../../contract/index.ts';

const input = (overrides: Partial<ApprovalInput> = {}): ApprovalInput => ({
  kind: 'make',
  subject: 'spec',
  idea: 'owner',
  autonomy: 'ask',
  decisions: [],
  crossedBound: false,
  steps: [],
  riskTags: [],
  boundStated: true,
  mitigation: false,
  ...overrides,
});

const codes = (overrides: Partial<ApprovalInput>): readonly string[] =>
  whoApproves(input(overrides)).reasons.map(reason => reason.code);

describe('whoApproves: by whose idea', () => {
  test('an owner idea is its lead’s to say yes to', () => {
    expect(whoApproves(input())).toMatchObject({ approver: 'lead' });
    expect(codes({})).toEqual(['owner-idea']);
    // the topic's word changes nothing for his own idea
    expect(codes({ autonomy: 'own' })).toEqual(['owner-idea']);
  });

  test('a mix idea is its lead’s too', () => {
    expect(whoApproves(input({ idea: 'mix' })).approver).toBe('lead');
    expect(codes({ idea: 'mix', autonomy: 'own' })).toEqual(['mix-idea']);
  });

  test('an agent idea runs on when the topic is left to run on its own', () => {
    expect(whoApproves(input({ idea: 'agent', autonomy: 'own' }))).toMatchObject({ approver: 'none' });
    expect(codes({ idea: 'agent', autonomy: 'own' })).toEqual(['agent-idea']);
  });

  test('an agent idea is its lead’s while nobody let the topic run on its own (the default)', () => {
    expect(whoApproves(input({ idea: 'agent', autonomy: 'ask' }))).toMatchObject({ approver: 'lead' });
    expect(codes({ idea: 'agent', autonomy: 'ask' })).toEqual(['topic-asks']);
  });
});

describe('whoApproves: the owner’s, whatever the idea', () => {
  const his = [{ code: 'the-four', text: 'it is about money' }] as const;
  test.each(['owner', 'agent', 'mix'] as const)(
    'what the caller found, before anything that needs no yes (%s)',
    idea => {
      for (const over of [
        {},
        { tinyWithLoop: true },
        { mitigation: true },
        { subject: 'design' },
        { kind: 'find-out' },
      ] as const) {
        const result = whoApproves(input({ idea, autonomy: 'own', ...over }), his);
        expect(result.approver).toBe('owner');
        expect(result.reasons[0]?.code).toBe('the-four');
      }
    },
  );
  test('"Ask me first" brings the owner every yes there is to say, and nothing that needs none', () => {
    const said = [{ code: 'topic-said-ask', text: 'the owner said it' }] as const;
    for (const over of [{}, { idea: 'agent' }, { idea: 'mix' }, { subject: 'design' }] as const)
      expect(whoApproves(input(over), said)).toEqual({ approver: 'owner', reasons: said });
    expect(whoApproves(input({ decisions: ['new'] }), said).reasons.map(reason => reason.code)).toEqual([
      'topic-said-ask',
      'new-decision',
    ]);
    for (const over of [{ tinyWithLoop: true }, { mitigation: true }, { kind: 'find-out' }] as const)
      expect(whoApproves(input(over), said).approver).toBe('none');
  });
  test.each(['money', 'prod'] as const)('the tag %s', tag => {
    expect(whoApproves(input({ idea: 'agent', autonomy: 'own', riskTags: [tag] }))).toMatchObject({
      approver: 'owner',
      reasons: [{ code: 'money-or-live' }],
    });
  });
  test('the reasons to look twice stand behind the owner’s', () => {
    expect(whoApproves(input({ decisions: ['new'] }), his).reasons.map(reason => reason.code)).toEqual([
      'the-four',
      'new-decision',
    ]);
  });
});

describe('whoApproves: what is weighed before the yes needs one, and the lead decides who says it', () => {
  const ideas = ['owner', 'agent', 'mix'] as const;
  test.each(ideas)('a new decision (%s)', idea => {
    expect(codes({ idea, autonomy: 'own', decisions: ['rule', 'new'] })).toEqual(['new-decision']);
    expect(whoApproves(input({ idea, autonomy: 'own', decisions: ['owner', 'lead', 'rule'] })).approver).toBe(
      idea === 'agent' ? 'none' : 'lead',
    );
  });
  test.each(ideas)('a crossed bound (%s)', idea => {
    expect(codes({ idea, autonomy: 'own', crossedBound: true })).toEqual(['crossed-bound']);
  });
  test.each(ideas)('a step with no undo (%s)', idea => {
    expect(codes({ idea, autonomy: 'own', kind: 'act', steps: [{ undo: true }, { undo: false }] })).toEqual([
      'step-without-undo',
    ]);
  });
  test.each(ideas)('a hard-to-undo risk tag (%s)', idea => {
    expect(codes({ idea, autonomy: 'own', riskTags: ['security', 'data'] })).toEqual(['hard-to-undo-risk']);
    expect(codes({ idea, autonomy: 'own', riskTags: ['security', 'contract'] })).not.toContain('hard-to-undo-risk');
  });
  test('every trigger is listed', () => {
    expect(
      codes({
        idea: 'agent',
        autonomy: 'own',
        decisions: ['new'],
        crossedBound: true,
        steps: [{ undo: false }],
        riskTags: ['data'],
      }),
    ).toEqual(['new-decision', 'crossed-bound', 'step-without-undo', 'hard-to-undo-risk']);
    expect(whoApproves(input({ idea: 'agent', autonomy: 'own', riskTags: ['data'] })).approver).toBe('lead');
  });
});

describe('whoApproves: a find-out (Discovery)', () => {
  test('inside a stated bound it runs on, whatever the idea', () => {
    for (const idea of ['owner', 'agent', 'mix'] as const)
      expect(whoApproves(input({ kind: 'find-out', idea, boundStated: true }))).toMatchObject({
        approver: 'none',
        reasons: [{ code: 'discovery-in-bound' }],
      });
  });
  test('with no stated bound the lead is asked', () => {
    expect(whoApproves(input({ kind: 'find-out', boundStated: false }))).toMatchObject({
      approver: 'lead',
      reasons: [{ code: 'discovery-no-bound' }],
    });
  });
  test('a crossed bound needs a yes even for a find-out', () => {
    expect(codes({ kind: 'find-out', crossedBound: true })).toEqual(['crossed-bound']);
  });
});

describe('whoApproves: a plan follows its spec', () => {
  test('no yes of its own, whatever the idea, risk or decisions', () => {
    for (const idea of ['owner', 'agent', 'mix'] as const)
      expect(
        whoApproves(input({ subject: 'plan', idea, decisions: ['new'], riskTags: ['data'], steps: [{ undo: false }] })),
      ).toMatchObject({ approver: 'none', reasons: [{ code: 'plan-follows-spec' }] });
  });
  test('a crossed bound needs one', () => {
    expect(whoApproves(input({ subject: 'plan', crossedBound: true }))).toMatchObject({ approver: 'lead' });
  });
});

describe('whoApproves: a tiny task with a loop', () => {
  test('a tiny make task with "loop: yes" takes its three-line plan at once: no yes, whoever had the idea and whatever the topic says', () => {
    for (const idea of ['owner', 'agent', 'mix'] as const)
      for (const autonomy of ['ask', 'own'] as const)
        expect(whoApproves(input({ idea, autonomy, tinyWithLoop: true }))).toMatchObject({
          approver: 'none',
          reasons: [{ code: 'tiny-with-loop' }],
        });
  });
  test('it is false by default and for any other kind: a yes is needed', () => {
    expect(whoApproves(input({ tinyWithLoop: false }))).toMatchObject({ approver: 'lead' });
    expect(whoApproves(input({ kind: 'act', idea: 'agent', autonomy: 'ask', tinyWithLoop: true }))).toMatchObject({
      approver: 'lead',
    });
  });
  test('what is to be weighed still needs a yes: a new decision, a crossed bound, a hard-to-undo tag', () => {
    expect(codes({ tinyWithLoop: true, decisions: ['new'] })).toEqual(['new-decision']);
    expect(codes({ tinyWithLoop: true, crossedBound: true })).toEqual(['crossed-bound']);
    expect(codes({ tinyWithLoop: true, riskTags: ['data'] })).toEqual(['hard-to-undo-risk']);
  });
  test('a plan still follows its spec', () => {
    expect(codes({ subject: 'plan', tinyWithLoop: true })).toEqual(['plan-follows-spec']);
  });
});

describe('whoApproves: a mitigation of an emergency', () => {
  const mitigation = (overrides: Partial<ApprovalInput> = {}) =>
    whoApproves(input({ kind: 'act', idea: 'agent', autonomy: 'ask', mitigation: true, ...overrides }));
  test('a reversible mitigation runs on whatever the idea and the topic say, and says why', () => {
    for (const idea of ['owner', 'agent', 'mix'] as const)
      for (const autonomy of ['ask', 'own'] as const)
        expect(mitigation({ idea, autonomy, steps: [{ undo: true }], riskTags: ['prod'] })).toMatchObject({
          approver: 'none',
          reasons: [{ code: 'emergency-mitigation' }],
        });
  });
  test('only what is hard to undo needs a yes: a step with no undo, a data or hard-to-undo tag; and money the owner’s', () => {
    expect(mitigation({ steps: [{ undo: true }, { undo: false }] }).reasons.map(reason => reason.code)).toEqual([
      'step-without-undo',
    ]);
    for (const tag of ['data', 'hard-to-undo'] as const)
      expect(mitigation({ riskTags: [tag] })).toMatchObject({
        approver: 'lead',
        reasons: [{ code: 'hard-to-undo-risk' }],
      });
    expect(mitigation({ riskTags: ['money'] })).toMatchObject({
      approver: 'owner',
      reasons: [{ code: 'money-or-live' }],
    });
  });
  test('so does what is to be weighed: a new decision and a crossed bound', () => {
    expect(mitigation({ decisions: ['new'] }).reasons.map(reason => reason.code)).toEqual(['new-decision']);
    expect(mitigation({ crossedBound: true }).reasons.map(reason => reason.code)).toEqual(['crossed-bound']);
  });
  test('a task that is no mitigation keeps every prod tag as a trigger', () => {
    expect(whoApproves(input({ idea: 'agent', autonomy: 'own', riskTags: ['prod'] })).approver).toBe('owner');
  });
});

describe('ApprovalInputSchema', () => {
  test('the idea and the topic word are required: leaving them out cannot read as a free pass', () => {
    expect(ApprovalInputSchema.safeParse({ kind: 'make', subject: 'spec' }).success).toBe(false);
    expect(
      ApprovalInputSchema.safeParse({ kind: 'make', subject: 'spec', idea: 'agent', autonomy: 'own' }).success,
    ).toBe(true);
  });
  test('an unknown key is refused', () => {
    expect(ApprovalInputSchema.safeParse({ ...input(), size: 'tiny' }).success).toBe(false);
  });
});

describe('a design', () => {
  const design = (over: Partial<ApprovalInput> = {}) =>
    whoApproves(input({ subject: 'design', idea: 'agent', autonomy: 'own', boundStated: false, ...over }));
  test('follows the rules of a make spec, whatever its task is', () => {
    expect(design().approver).toBe('none');
    expect(design({ autonomy: 'ask' }).approver).toBe('lead');
    expect(design({ idea: 'owner' }).approver).toBe('lead');
    expect(design({ decisions: ['new'] }).reasons[0]?.code).toBe('new-decision');
    expect(design({ riskTags: ['data'] }).approver).toBe('lead');
    expect(design({ riskTags: ['money'] }).approver).toBe('owner');
  });
  test('is not let through by a question’s bound, nor by a tiny plan’s loop, which let a spec run on', () => {
    const question = { kind: 'find-out', boundStated: true, idea: 'owner' } as const;
    expect(design(question).approver).toBe('lead');
    expect(design({ ...question, subject: 'spec' }).approver).toBe('none');
    expect(design({ tinyWithLoop: true, idea: 'owner' }).approver).toBe('lead');
    expect(design({ tinyWithLoop: true, idea: 'owner', subject: 'spec' }).approver).toBe('none');
  });
});
