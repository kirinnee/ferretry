import { describe, expect, test } from 'bun:test';
import { ApprovalInputSchema, whoApproves, type ApprovalInput } from '../../../contract/index.ts';

const input = (overrides: Partial<ApprovalInput> = {}): ApprovalInput => ({
  kind: 'make',
  size: 'medium',
  subject: 'spec',
  topLevel: false,
  decisions: [],
  crossedBound: false,
  steps: [],
  riskTags: [],
  riskLevel: 'low',
  boundStated: true,
  ...overrides,
});

const codes = (overrides: Partial<ApprovalInput>): readonly string[] =>
  whoApproves(input(overrides)).reasons.map(reason => reason.code);

describe('whoApproves: the owner', () => {
  test('the spec of a top-level task', () => {
    expect(whoApproves(input({ topLevel: true })).approver).toBe('owner');
    expect(codes({ topLevel: true })).toEqual(['top-level-spec']);
  });

  test('a child spec goes to the lead', () => {
    expect(whoApproves(input())).toEqual({
      approver: 'lead',
      reasons: [expect.objectContaining({ code: 'lead-default' })],
    });
  });

  test('a decision marked new', () => {
    expect(codes({ decisions: ['rule', 'new'] })).toEqual(['new-decision']);
    expect(whoApproves(input({ decisions: ['owner', 'lead', 'rule'] })).approver).toBe('lead');
  });

  test('a crossed bound', () => {
    expect(codes({ crossedBound: true })).toEqual(['crossed-bound']);
  });

  test('an act step with no undo, but not when every step has one', () => {
    expect(codes({ kind: 'act', steps: [{ undo: true }, { undo: false }] })).toEqual(['step-without-undo']);
    expect(whoApproves(input({ kind: 'act', steps: [{ undo: true }] })).approver).toBe('lead');
  });

  test.each(['data', 'prod', 'money', 'hard-to-undo'] as const)('the risk tag %s', tag => {
    expect(codes({ riskTags: [tag] })).toEqual(['hard-to-undo-risk']);
  });

  test.each(['security', 'contract', 'multi-repo'] as const)('the risk tag %s alone is not an owner trigger', tag => {
    expect(whoApproves(input({ riskTags: [tag] })).approver).toBe('lead');
  });

  test('every trigger that holds is named', () => {
    expect(codes({ topLevel: true, decisions: ['new'], crossedBound: true, riskTags: ['prod'] })).toEqual([
      'top-level-spec',
      'new-decision',
      'crossed-bound',
      'hard-to-undo-risk',
    ]);
  });
});

describe('whoApproves: no yes needed', () => {
  test('a tiny make runs without a yes, even as a top-level task', () => {
    expect(whoApproves(input({ size: 'tiny' }))).toEqual({
      approver: 'none',
      reasons: [expect.objectContaining({ code: 'tiny-make' })],
    });
    expect(whoApproves(input({ size: 'tiny', topLevel: true })).approver).toBe('none');
  });

  test('a tiny make with a hard-to-undo trigger still needs the owner', () => {
    expect(whoApproves(input({ size: 'tiny', riskTags: ['data'] })).approver).toBe('owner');
    expect(whoApproves(input({ size: 'tiny', decisions: ['new'] })).approver).toBe('owner');
  });

  test('risk outranks size: a tiny make with a risk level above low goes to the lead', () => {
    for (const riskLevel of ['medium', 'high'] as const) {
      expect(whoApproves(input({ size: 'tiny', riskLevel }))).toEqual({
        approver: 'lead',
        reasons: [expect.objectContaining({ code: 'risk-outranks-size' })],
      });
      expect(whoApproves(input({ size: 'tiny', riskLevel, topLevel: true })).approver).toBe('lead');
    }
  });

  test.each(['security', 'contract', 'multi-repo'] as const)(
    'risk outranks size: a tiny make tagged %s goes to the lead, not the owner',
    tag => {
      expect(whoApproves(input({ size: 'tiny', riskTags: [tag] }))).toEqual({
        approver: 'lead',
        reasons: [expect.objectContaining({ code: 'risk-outranks-size' })],
      });
    },
  );

  test('a tiny make that is low risk with no tags still runs without a yes', () => {
    expect(whoApproves(input({ size: 'tiny', riskLevel: 'low', riskTags: [] })).approver).toBe('none');
  });

  test('a find-out with no stated bound is not in-bound: the lead approves, top-level or not', () => {
    expect(whoApproves(input({ kind: 'find-out', boundStated: false }))).toEqual({
      approver: 'lead',
      reasons: [expect.objectContaining({ code: 'find-out-no-bound' })],
    });
    expect(whoApproves(input({ kind: 'find-out', size: 'tiny', boundStated: false, topLevel: true })).approver).toBe(
      'lead',
    );
  });

  test('a find-out with no stated bound that also crossed one needs the owner', () => {
    expect(whoApproves(input({ kind: 'find-out', boundStated: false, crossedBound: true })).approver).toBe('owner');
  });

  test('a find-out inside its bound, top-level or not', () => {
    expect(whoApproves(input({ kind: 'find-out' })).approver).toBe('none');
    expect(whoApproves(input({ kind: 'find-out', topLevel: true })).approver).toBe('none');
    expect(codes({ kind: 'find-out' })).toEqual(['find-out-in-bound']);
  });

  test('a find-out that crossed its bound needs the owner', () => {
    expect(whoApproves(input({ kind: 'find-out', crossedBound: true })).approver).toBe('owner');
  });

  test('a tiny act is not exempt: only make is', () => {
    expect(whoApproves(input({ kind: 'act', size: 'tiny' })).approver).toBe('lead');
  });
});

describe('whoApproves: plans', () => {
  test('a plan goes to the lead, even on a top-level task', () => {
    expect(whoApproves(input({ subject: 'plan', topLevel: true })).approver).toBe('lead');
  });

  test('a plan with an owner trigger goes to the owner', () => {
    expect(whoApproves(input({ subject: 'plan', decisions: ['new'] })).approver).toBe('owner');
    expect(whoApproves(input({ subject: 'plan', riskTags: ['money'] })).approver).toBe('owner');
    expect(whoApproves(input({ subject: 'plan', crossedBound: true })).approver).toBe('owner');
  });
});

describe('ApprovalInputSchema', () => {
  test('the optional lists default to empty', () => {
    const parsed = ApprovalInputSchema.parse({
      kind: 'make',
      size: 'small',
      subject: 'spec',
      topLevel: false,
      riskLevel: 'low',
    });
    expect(parsed.boundStated).toBe(false);
    expect(parsed.decisions).toEqual([]);
    expect(parsed.steps).toEqual([]);
    expect(parsed.riskTags).toEqual([]);
    expect(parsed.crossedBound).toBe(false);
  });

  test('the risk level is required: leaving it out does not read as low', () => {
    expect(
      ApprovalInputSchema.safeParse({ kind: 'make', size: 'tiny', subject: 'spec', topLevel: false }).success,
    ).toBe(false);
  });

  test('refuses an unknown decision mark', () => {
    expect(
      ApprovalInputSchema.safeParse({
        kind: 'make',
        size: 'small',
        subject: 'spec',
        topLevel: false,
        riskLevel: 'low',
        decisions: ['maybe'],
      }).success,
    ).toBe(false);
  });
});
