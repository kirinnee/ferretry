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
  test('an owner idea goes to the owner', () => {
    expect(whoApproves(input())).toMatchObject({ approver: 'owner' });
    expect(codes({})).toEqual(['owner-idea']);
    // the topic's word changes nothing for his own idea
    expect(codes({ autonomy: 'own' })).toEqual(['owner-idea']);
  });

  test('a mix idea comes to the owner first', () => {
    expect(codes({ idea: 'mix', autonomy: 'own' })).toEqual(['mix-idea']);
  });

  test('an agent idea runs on when the topic is left to run on its own', () => {
    expect(whoApproves(input({ idea: 'agent', autonomy: 'own' }))).toMatchObject({ approver: 'none' });
    expect(codes({ idea: 'agent', autonomy: 'own' })).toEqual(['agent-idea']);
  });

  test('an agent idea comes to the owner when the topic asks every time (the default)', () => {
    expect(whoApproves(input({ idea: 'agent', autonomy: 'ask' }))).toMatchObject({ approver: 'owner' });
    expect(codes({ idea: 'agent', autonomy: 'ask' })).toEqual(['topic-asks']);
  });
});

describe('whoApproves: still the owner, whatever the idea', () => {
  const ideas = ['owner', 'agent', 'mix'] as const;
  test.each(ideas)('a new decision (%s)', idea => {
    expect(codes({ idea, autonomy: 'own', decisions: ['rule', 'new'] })).toEqual(['new-decision']);
    expect(whoApproves(input({ idea, autonomy: 'own', decisions: ['owner', 'lead', 'rule'] })).approver).not.toBe(
      idea === 'agent' ? 'owner' : 'none',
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
        riskTags: ['money'],
      }),
    ).toEqual(['new-decision', 'crossed-bound', 'step-without-undo', 'hard-to-undo-risk']);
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
  test('a crossed bound is the owner even for a find-out', () => {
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
  test('a crossed bound is still the owner', () => {
    expect(whoApproves(input({ subject: 'plan', crossedBound: true }))).toMatchObject({ approver: 'owner' });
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
  test('it is false by default and for any other kind: the owner is asked as before', () => {
    expect(whoApproves(input({ tinyWithLoop: false }))).toMatchObject({ approver: 'owner' });
    expect(whoApproves(input({ kind: 'act', idea: 'agent', autonomy: 'ask', tinyWithLoop: true }))).toMatchObject({
      approver: 'owner',
    });
  });
  test('the owner triggers still win: a new decision, a crossed bound, a hard-to-undo tag', () => {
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
  test('only what is hard to undo comes to the owner: a step with no undo, a data, money or hard-to-undo tag', () => {
    expect(mitigation({ steps: [{ undo: true }, { undo: false }] }).reasons.map(reason => reason.code)).toEqual([
      'step-without-undo',
    ]);
    for (const tag of ['data', 'money', 'hard-to-undo'] as const)
      expect(mitigation({ riskTags: [tag] })).toMatchObject({
        approver: 'owner',
        reasons: [{ code: 'hard-to-undo-risk' }],
      });
  });
  test('the mandatory triggers are kept: a new decision and a crossed bound', () => {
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
    expect(design({ autonomy: 'ask' }).approver).toBe('owner');
    expect(design({ idea: 'owner' }).approver).toBe('owner');
    expect(design({ decisions: ['new'] }).reasons[0]?.code).toBe('new-decision');
    expect(design({ riskTags: ['data'] }).approver).toBe('owner');
  });
  test('is not let through by a question’s bound, nor by a tiny plan’s loop, which let a spec run on', () => {
    const question = { kind: 'find-out', boundStated: true, idea: 'owner' } as const;
    expect(design(question).approver).toBe('owner');
    expect(design({ ...question, subject: 'spec' }).approver).toBe('none');
    expect(design({ tinyWithLoop: true, idea: 'owner' }).approver).toBe('owner');
    expect(design({ tinyWithLoop: true, idea: 'owner', subject: 'spec' }).approver).toBe('none');
  });
});
