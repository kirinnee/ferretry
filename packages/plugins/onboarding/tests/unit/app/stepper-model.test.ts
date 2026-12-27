import { describe, expect, it } from 'bun:test';
import {
  allDone,
  deriveSteps,
  hasOpenStep,
  STEP_IDS,
  type StepperFacts,
  UNKNOWN_FACTS,
  hasKnownOpenStep,
  holdsPage,
  lineSteps,
  lineWords,
  stepsForLine,
  withFact,
} from '../../../app/features/stepper/stepper-model.ts';

const facts = (over: Partial<StepperFacts>): StepperFacts => ({
  passkey: true,
  name: true,
  setup: true,
  project: true,
  ...over,
});
const states = (input: StepperFacts): string[] => deriveSteps(input).map(step => `${step.id}:${step.state}`);

describe('the first-run stepper derivation', () => {
  it('lists the five steps in the owner’s order', () => {
    expect(deriveSteps(UNKNOWN_FACTS).map(step => step.id)).toEqual([...STEP_IDS]);
    expect(deriveSteps(UNKNOWN_FACTS).map(step => step.title)).toEqual([
      'Paired',
      'Passkey',
      'Name',
      'Setup',
      'Project',
    ]);
  });

  it('a fresh machine: paired, everything else open, the passkey the one to do now', () => {
    const fresh = facts({ passkey: false, name: false, setup: false, project: false });
    expect(states(fresh)).toEqual(['pair:done', 'passkey:current', 'name:next', 'setup:next', 'project:next']);
  });

  it.each([
    ['passkey', facts({ passkey: false })],
    ['name', facts({ name: false })],
    ['setup', facts({ setup: false })],
    ['project', facts({ project: false })],
  ] as const)('only the %s step open: it is the current one and everything else is done', (open, input) => {
    const steps = deriveSteps(input);
    expect(steps.filter(step => step.state === 'current').map(step => step.id)).toEqual([open]);
    expect(steps.filter(step => step.state === 'done')).toHaveLength(4);
  });

  it('the current step is the FIRST open one, even when a later one is done (name named before the passkey)', () => {
    expect(states(facts({ passkey: false, name: true, setup: false }))).toEqual([
      'pair:done',
      'passkey:current',
      'name:done',
      'setup:next',
      'project:done',
    ]);
  });

  it('a fact the machine could not say is unknown, never guessed open or done, and nothing after it is the current step', () => {
    expect(states({ ...UNKNOWN_FACTS, name: false })).toEqual([
      'pair:done',
      'passkey:unknown',
      'name:next',
      'setup:unknown',
      'project:unknown',
    ]);
  });

  it('shows only when a step is known to be open: all done or all unreadable shows nothing to do', () => {
    expect(hasOpenStep(deriveSteps(facts({})))).toBe(false);
    expect(hasOpenStep(deriveSteps(UNKNOWN_FACTS))).toBe(false);
    expect(hasOpenStep(deriveSteps(facts({ project: false })))).toBe(true);
    // An open step behind an unread one is not drawn yet: it would be the wrong button once the earlier one answers.
    expect(hasOpenStep(deriveSteps({ ...UNKNOWN_FACTS, setup: false }))).toBe(false);
  });

  it('is finished only when every step is known and done', () => {
    expect(allDone(deriveSteps(facts({})))).toBe(true);
    expect(allDone(deriveSteps(facts({ project: undefined })))).toBe(false);
    expect(allDone(deriveSteps(facts({ project: false })))).toBe(false);
  });

  it('a locked fact is still to do: it takes the current step and says it is locked', () => {
    const steps = deriveSteps(facts({ passkey: 'locked', setup: 'locked' }));
    expect(steps.map(step => `${step.id}:${step.state}${step.locked === true ? ':locked' : ''}`)).toEqual([
      'pair:done',
      'passkey:current:locked',
      'name:done',
      'setup:next:locked',
      'project:done',
    ]);
    expect(hasOpenStep(steps)).toBe(true);
  });

  it('a locked answer never erases what is already known, but fills what is not', () => {
    expect(withFact(facts({ setup: true }), 'setup', 'locked').setup).toBe(true);
    expect(withFact(facts({ setup: false }), 'setup', 'locked').setup).toBe(false);
    expect(withFact(UNKNOWN_FACTS, 'setup', 'locked').setup).toBe('locked');
    expect(withFact(facts({ setup: 'locked' }), 'setup', true).setup).toBe(true);
  });

  it('only a step the machine said is not done counts as known open (an Unlock wait does not)', () => {
    expect(hasKnownOpenStep(deriveSteps(facts({ passkey: 'locked', setup: 'locked' })))).toBe(false);
    expect(hasKnownOpenStep(deriveSteps(facts({ passkey: 'locked', setup: false })))).toBe(true);
    expect(hasKnownOpenStep(deriveSteps(facts({})))).toBe(false);
  });
});

describe('what holds the page, and what the line says', () => {
  const ALL_HELD: StepperFacts = { passkey: true, name: true, setup: true, project: true };

  it('holds the page ALONE only while Setup itself is open', () => {
    expect(holdsPage(deriveSteps({ ...ALL_HELD, setup: false }))).toBe(true);
    expect(holdsPage(deriveSteps({ ...ALL_HELD, passkey: false, setup: false }))).toBe(true);
    // Setup done, a passkey, a name or a project left: Home stays whole under one line.
    expect(holdsPage(deriveSteps({ ...ALL_HELD, passkey: false }))).toBe(false);
    expect(holdsPage(deriveSteps({ ...ALL_HELD, name: false }))).toBe(false);
    expect(holdsPage(deriveSteps({ ...ALL_HELD, project: false }))).toBe(false);
    // Nothing open at all holds nothing.
    expect(holdsPage(deriveSteps(ALL_HELD))).toBe(false);
  });

  it('the line never speaks of the passkey: it counts the name and the project only', () => {
    const line = (over: Partial<StepperFacts>) => lineSteps(deriveSteps({ ...ALL_HELD, ...over }));
    // Only the passkey left: nothing open on the line.
    expect(line({ passkey: false }).some(step => step.state === 'current' || step.state === 'next')).toBe(false);
    expect(stepsForLine(deriveSteps({ ...ALL_HELD, passkey: false }))).toBeUndefined();
    expect(stepsForLine(deriveSteps(ALL_HELD))).toHaveLength(5);
    expect(line({ passkey: false }).map(step => step.id)).not.toContain('passkey');
    // A passkey and a project left: the project is the last step, and the one to do.
    expect(lineWords(line({ passkey: false, project: false }), true)).toBe(
      'Last step: add a project, where your first ferret works',
    );
    expect(lineWords(line({ passkey: false, project: false }), false)).toBe('Last step: a project');
    expect(lineWords(line({ name: false }), false)).toBe('Last step: a name');
    expect(lineWords(line({ passkey: false, name: false, project: false }), false)).toBe('2 steps left: a name');
    expect(line({ passkey: false, name: false, project: false }).find(step => step.state === 'current')?.id).toBe(
      'name',
    );
  });
});
