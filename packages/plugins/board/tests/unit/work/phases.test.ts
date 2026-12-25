import { describe, expect, test } from 'bun:test';
import {
  CARD_PHASES,
  CARD_STATES,
  allowedMoves,
  isTerminalStage,
  moveTo,
  nextPhase,
  type CardPhase,
} from '../../../contract/index.ts';
import { ctx } from './fixtures.ts';

const walk = (start: CardPhase, context = ctx()): readonly CardPhase[] => {
  const path: CardPhase[] = [start];
  for (let next = nextPhase(start, context); next !== null; next = nextPhase(next, context)) path.push(next);
  return path;
};

describe('nextPhase', () => {
  test('the plain make path', () => {
    expect(walk('triage')).toEqual(['triage', 'spec', 'work', 'built', 'done']);
  });

  test('discovery only when triage asked, plans only when the spec splits, proven only with a proof check', () => {
    expect(walk('triage', ctx({ needsDiscovery: true, splits: true, hasProvenCheck: true }))).toEqual([
      'triage',
      'discovery',
      'spec',
      'plans',
      'work',
      'built',
      'proven',
      'done',
    ]);
  });

  test('the other kinds finish straight from work: built and proven are make milestones', () => {
    for (const kind of ['find-out', 'act', 'watch'] as const) {
      expect(walk('triage', ctx({ kind, hasProvenCheck: true }))).toEqual(['triage', 'spec', 'work', 'done']);
    }
  });

  test('done has no next phase', () => {
    expect(nextPhase('done', ctx())).toBeNull();
  });
});

describe('moveTo', () => {
  test('a legal forward move is made', () => {
    expect(moveTo('triage', 'spec', ctx())).toEqual({ ok: true, value: 'spec' });
  });

  test('discovery may not be skipped when triage asked, nor entered when it did not', () => {
    const skipped = moveTo('triage', 'spec', ctx({ needsDiscovery: true }));
    expect(skipped.ok ? null : skipped.error.code).toBe('discovery-required');
    const extra = moveTo('triage', 'discovery', ctx());
    expect(extra.ok ? null : extra.error.code).toBe('discovery-not-needed');
  });

  test('discovery does not hand over to the spec while a blocking assumption is open', () => {
    const open = ctx({ needsDiscovery: true, discoveryCleared: false });
    const refused = moveTo('discovery', 'spec', open);
    expect(refused.ok ? null : refused.error.code).toBe('discovery-open');
    expect(allowedMoves('discovery', open)).not.toContain('spec');
    // it can still be parked or dropped while it waits
    expect(moveTo('discovery', 'parked', open).ok).toBe(true);
    expect(moveTo('discovery', 'spec', ctx({ needsDiscovery: true, discoveryCleared: true })).ok).toBe(true);
  });

  test('triage cannot reach the spec with a blocking assumption open, discovery named or not', () => {
    const open = ctx({ discoveryCleared: false });
    const refused = moveTo('triage', 'spec', open);
    expect(refused.ok ? null : refused.error.code).toBe('discovery-open');
    expect(allowedMoves('triage', open)).not.toContain('spec');
    expect(moveTo('triage', 'spec', ctx()).ok).toBe(true);
  });

  test('a parked or stalled task cannot resume past an open discovery', () => {
    const resumable = {
      parked: ['spec', 'plans', 'work', 'built', 'proven'],
      stalled: ['spec', 'plans', 'work'],
    } as const;
    for (const [from, targets] of Object.entries(resumable) as [keyof typeof resumable, readonly CardPhase[]][]) {
      for (const resumeTo of targets) {
        const open = ctx({
          needsDiscovery: true,
          discoveryCleared: false,
          splits: true,
          hasProvenCheck: true,
          resumeTo,
        });
        const refused = moveTo(from, resumeTo, open);
        expect(refused.ok ? null : refused.error.code).toBe('discovery-open');
        expect(allowedMoves(from, open)).not.toContain(resumeTo);
        // the same task resumes once discovery is cleared
        expect(moveTo(from, resumeTo, { ...open, discoveryCleared: true }).ok).toBe(true);
      }
    }
  });

  test('a parked task may still go back to discovery itself while it is open', () => {
    const open = ctx({ needsDiscovery: true, discoveryCleared: false, resumeTo: 'discovery' });
    expect(moveTo('parked', 'discovery', open).ok).toBe(true);
    expect(moveTo('parked', 'triage', { ...open, resumeTo: 'triage' }).ok).toBe(true);
  });

  test('plans may not be skipped when the spec splits, nor entered when it does not', () => {
    const skipped = moveTo('spec', 'work', ctx({ splits: true }));
    expect(skipped.ok ? null : skipped.error.code).toBe('plans-required');
    const extra = moveTo('spec', 'plans', ctx());
    expect(extra.ok ? null : extra.error.code).toBe('plans-not-needed');
  });

  test('a make task is built before it is done, and proven before done when it has a proof check', () => {
    const skip = moveTo('work', 'done', ctx());
    expect(skip.ok ? null : skip.error.code).toBe('proof-required');
    const unproven = moveTo('built', 'done', ctx({ hasProvenCheck: true }));
    expect(unproven.ok ? null : unproven.error.code).toBe('proof-required');
    expect(moveTo('built', 'done', ctx()).ok).toBe(true);
    expect(moveTo('proven', 'done', ctx({ hasProvenCheck: true })).ok).toBe(true);
  });

  test('proven needs a proof check', () => {
    const none = moveTo('built', 'proven', ctx());
    expect(none.ok ? null : none.error.code).toBe('no-proof-check');
  });

  test('built and proven are refused for the other kinds', () => {
    const built = moveTo('work', 'built', ctx({ kind: 'act' }));
    expect(built.ok ? null : built.error.code).toBe('no-milestones-for-kind');
    const proven = moveTo('built', 'proven', ctx({ kind: 'watch', hasProvenCheck: true }));
    expect(proven.ok ? null : proven.error.code).toBe('no-milestones-for-kind');
  });

  test('no moving backwards or sideways', () => {
    const back = moveTo('work', 'spec', ctx());
    expect(back.ok ? null : back.error.code).toBe('no-such-move');
    const jump = moveTo('triage', 'work', ctx());
    expect(jump.ok ? null : jump.error.code).toBe('no-such-move');
  });

  test.each(['done', 'superseded', 'dropped'] as const)('%s is terminal: nothing moves it', stage => {
    expect(isTerminalStage(stage)).toBe(true);
    expect(allowedMoves(stage, ctx({ resumeTo: 'work' }))).toEqual([]);
    const refused = moveTo(stage, 'work', ctx());
    expect(refused.ok ? null : refused.error.code).toBe('terminal');
  });

  test('every unfinished phase can be parked, failed, superseded or dropped', () => {
    for (const phase of CARD_PHASES.filter(p => p !== 'done')) {
      for (const state of ['parked', 'failed', 'superseded', 'dropped'] as const) {
        expect(moveTo(phase, state, ctx()).ok).toBe(true);
      }
    }
  });

  test('only a ready or running task can be stalled', () => {
    expect(moveTo('work', 'stalled', ctx()).ok).toBe(true);
    expect(moveTo('spec', 'stalled', ctx()).ok).toBe(true);
    expect(moveTo('triage', 'stalled', ctx()).ok).toBe(false);
    expect(moveTo('built', 'stalled', ctx()).ok).toBe(false);
  });

  test('a parked or stalled task returns to the phase it left, and only that', () => {
    expect(moveTo('parked', 'work', ctx({ resumeTo: 'work' })).ok).toBe(true);
    const wrong = moveTo('parked', 'spec', ctx({ resumeTo: 'work' }));
    expect(wrong.ok ? null : wrong.error.code).toBe('resume-target-mismatch');
    const none = moveTo('stalled', 'work', ctx());
    expect(none.ok ? null : none.error.code).toBe('no-resume-target');
    expect(moveTo('stalled', 'work', ctx({ resumeTo: 'work' })).ok).toBe(true);
  });

  test('a task parked from a phase can only come back to a phase the task can have been at', () => {
    // done was never a phase a task could be parked from
    const done = moveTo('parked', 'done', ctx({ resumeTo: 'done' }));
    expect(done.ok ? null : done.error.code).toBe('resume-target-invalid');
    expect(allowedMoves('parked', ctx({ resumeTo: 'done' }))).toEqual(['superseded', 'dropped']);
    // the same task, with every optional phase on, still cannot skip to done
    const rich = ctx({ needsDiscovery: true, splits: true, hasProvenCheck: true, resumeTo: 'done' });
    expect(moveTo('parked', 'done', rich).ok).toBe(false);
  });

  test('a watch, act or find-out task cannot resume to a make milestone', () => {
    for (const kind of ['watch', 'act', 'find-out'] as const) {
      for (const resumeTo of ['built', 'proven'] as const) {
        for (const from of ['parked', 'stalled'] as const) {
          const refused = moveTo(from, resumeTo, ctx({ kind, hasProvenCheck: true, resumeTo }));
          expect(refused.ok ? null : refused.error.code).toBe('resume-target-invalid');
        }
      }
    }
  });

  test('a stalled task resumes only to a schedulable phase (spec, plans, work), never to one it could not stall from', () => {
    for (const resumeTo of ['triage', 'discovery', 'built', 'proven', 'done'] as const) {
      const rich = ctx({ needsDiscovery: true, hasProvenCheck: true, resumeTo });
      const refused = moveTo('stalled', resumeTo, rich);
      expect(refused.ok ? null : refused.error.code).toBe('resume-target-invalid');
    }
    expect(moveTo('stalled', 'spec', ctx({ resumeTo: 'spec' })).ok).toBe(true);
    expect(moveTo('stalled', 'plans', ctx({ splits: true, resumeTo: 'plans' })).ok).toBe(true);
  });

  test('a parked task resumes to every unfinished phase its task has', () => {
    const rich = ctx({ needsDiscovery: true, splits: true, hasProvenCheck: true });
    for (const resumeTo of ['triage', 'discovery', 'spec', 'plans', 'work', 'built', 'proven'] as const) {
      expect(moveTo('parked', resumeTo, { ...rich, resumeTo }).ok).toBe(true);
    }
  });

  test('a parked task cannot resume to a phase its task skips (discovery, plans, proven)', () => {
    for (const resumeTo of ['discovery', 'plans', 'proven'] as const) {
      expect(moveTo('parked', resumeTo, ctx({ resumeTo })).ok).toBe(false);
    }
  });

  test('a stalled task can fail when its deadline passes; a failed one is decided on, not resumed', () => {
    expect(moveTo('stalled', 'failed', ctx()).ok).toBe(true);
    expect(allowedMoves('failed', ctx({ resumeTo: 'work' }))).toEqual(['parked', 'superseded', 'dropped']);
  });

  test('a make task at work with no spec may go back to its plan; one with a plan, and every other kind, may not', () => {
    expect(allowedMoves('work', ctx({ quick: true }))).toContain('spec');
    expect(moveTo('work', 'spec', ctx({ quick: true })).ok).toBe(true);
    expect(allowedMoves('work', ctx())).not.toContain('spec');
    expect(allowedMoves('work', ctx({ quick: true, kind: 'act' }))).not.toContain('spec');
    expect(allowedMoves('built', ctx({ quick: true }))).not.toContain('spec');
    expect(allowedMoves('work', ctx({ quick: true, discoveryCleared: false }))).not.toContain('spec');
  });

  test('every state and phase is a known stage', () => {
    expect(CARD_STATES).toEqual(['parked', 'superseded', 'dropped', 'stalled', 'failed']);
    expect(CARD_PHASES).toHaveLength(8);
  });
});
