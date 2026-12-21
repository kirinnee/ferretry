/** W1-16: what the machine may do at the step a page is at, and the order a recipe records (names and kinds only). */
import { describe, expect, it } from 'bun:test';
import type { BrowserStepReading } from '@ferretry/plugin-browsers/contract';
import {
  consentExceeds,
  proposedOrder,
  RECIPE_STEPS_MAX,
  RecipeStepsSchema,
  recordStep,
  stepsRecipe,
} from '../../../contract/routes/index.ts';
import { decideStep, type StepHolds } from '../../../daemon/lib/recipe-step.ts';

const ALL: StepHolds = { username: true, password: true, code: true };
const login: BrowserStepReading = {
  kind: 'login',
  fields: [
    { selector: '#a', role: 'username' },
    { selector: '#b', role: 'password' },
  ],
};

describe('decideStep', () => {
  it('should fill a confident step when the account holds every field it asks for', () => {
    expect(decideStep(login, ALL)).toEqual({ do: 'fill', fields: login.kind === 'login' ? login.fields : [] });
  });

  it('should stop, saying which step, when the account holds less than the step asks for', () => {
    expect(decideStep(login, { ...ALL, password: false })).toEqual({
      do: 'stop',
      step: 'login',
      why: 'the account holds no password for this step',
    });
    expect(
      decideStep({ kind: 'code', fields: [{ selector: '#c', role: 'code' }] }, { ...ALL, code: false }),
    ).toMatchObject({
      do: 'stop',
      step: 'code',
    });
  });

  it('should stop at an unknown step with a fixed sentence, never page text', () => {
    const stopped = decideStep({ kind: 'unknown', why: 'unclear-box' }, ALL);
    expect(stopped).toEqual({
      do: 'stop',
      step: 'unknown',
      why: 'a box on the page is not one this sign-in can tell the purpose of',
    });
  });

  it('should choose only the entry the reader proved is the cleared account', () => {
    expect(decideStep({ kind: 'picker', choose: '#x' }, ALL)).toEqual({ do: 'choose', selector: '#x' });
    expect(decideStep({ kind: 'picker' }, ALL)).toMatchObject({ do: 'stop', step: 'picker' });
  });

  it('should go on at a consent screen only when it asks nothing the recipe has not recorded', () => {
    const consent: BrowserStepReading = { kind: 'consent', asks: ['read your email'] };
    expect(decideStep(consent, ALL, ['read your email', 'see your profile'])).toEqual({ do: 'consent' });
    expect(decideStep(consent, ALL, ['see your profile'])).toMatchObject({ do: 'stop', step: 'consent' });
    // First time seen: nothing is recorded, so the owner decides.
    expect(decideStep(consent, ALL)).toMatchObject({ do: 'stop', step: 'consent' });
  });
});

describe('the order a recipe records', () => {
  const origin = 'https://idp.example';

  it('should add each step once, in the order seen, and hold no value', () => {
    // Act
    const order = [
      { origin, kind: 'username' as const },
      { origin, kind: 'password' as const },
      { origin, kind: 'username' as const },
      { origin, kind: 'code' as const },
    ].reduce<ReturnType<typeof recordStep>>((so, seen) => recordStep(so, seen), []);
    // Assert
    expect(order.map(step => step.kind)).toEqual(['username', 'password', 'code']);
    expect(RecipeStepsSchema.safeParse(order).success).toBe(true);
  });

  it('should keep a step on another origin apart and cap the order', () => {
    expect(recordStep([{ origin, kind: 'code' }], { origin: 'https://other.example', kind: 'code' })).toHaveLength(2);
    const many = Array.from({ length: RECIPE_STEPS_MAX + 3 }, (_, at) => `https://h${String(at)}.example`).reduce<
      ReturnType<typeof recordStep>
    >((so, each) => recordStep(so, { origin: each, kind: 'login' }), []);
    expect(many).toHaveLength(RECIPE_STEPS_MAX);
    expect(many.at(-1)?.origin).toBe(`https://h${String(RECIPE_STEPS_MAX + 2)}.example`);
  });

  it('should never write the consent lines itself', () => {
    expect(recordStep([], { origin, kind: 'consent' })).toEqual([{ origin, kind: 'consent' }]);
  });

  it('should name only the consent lines the recipe has not recorded', () => {
    expect(consentExceeds(['a', 'b'], ['a', 'c'])).toEqual(['c']);
    expect(consentExceeds(undefined, ['a'])).toEqual(['a']);
    expect(consentExceeds(['a'], [])).toEqual([]);
  });

  it('should refuse a step with a value-shaped extra field or a non-exact origin', () => {
    expect(RecipeStepsSchema.safeParse([{ origin, kind: 'login', value: 'x' }]).success).toBe(false);
    expect(RecipeStepsSchema.safeParse([{ origin: 'https://*.example.com', kind: 'login' }]).success).toBe(false);
  });
});

describe('the order a proposal would write (W1-16 part 2)', () => {
  const origin = 'https://idp.example';

  it('should propose nothing when the run saw only steps the recipe already has', () => {
    expect(proposedOrder([{ origin, kind: 'login' }], [{ origin, kind: 'login' }])).toBeUndefined();
    expect(proposedOrder(undefined, [])).toBeUndefined();
  });

  it('should add each new step after the last, once, and never touch what the owner approved', () => {
    const order = proposedOrder(
      [{ origin, kind: 'username' }],
      [
        { origin, kind: 'username' },
        { origin, kind: 'password' },
        { origin, kind: 'password' },
      ],
    );
    expect(order).toEqual([
      { origin, kind: 'username' },
      { origin, kind: 'password' },
    ]);
    expect(RecipeStepsSchema.safeParse(order).success).toBe(true);
  });

  it('should carry a consent screen’s lines for the owner to approve, widened only into the proposal', () => {
    const recorded = [{ origin, kind: 'consent' as const, asks: ['read your email'] }];
    expect(proposedOrder(recorded, [{ origin, kind: 'consent', asks: ['read your email'] }])).toBeUndefined();
    expect(proposedOrder(recorded, [{ origin, kind: 'consent', asks: ['see your name'] }])).toEqual([
      { origin, kind: 'consent', asks: ['read your email', 'see your name'] },
    ]);
    // The recorded order itself is never changed by it.
    expect(recorded[0]?.asks).toEqual(['read your email']);
  });

  it('should word an order for a sign-in with no recipe in plain kinds only', () => {
    expect(
      stepsRecipe([
        { origin, kind: 'username' },
        { origin, kind: 'password' },
      ]),
    ).toBe('Signs in step by step: username, then password.');
  });

  it('should propose new password limits on an existing step, preserve impossible minima, and leave recorded limits untouched', () => {
    const recorded = [{ origin, kind: 'password' as const, limits: { maxLength: 24 } }];
    const seen = [
      { origin, kind: 'password' as const, limits: { minLength: 10000, maxLength: 12, classes: ['digit' as const] } },
    ];
    const proposed = RecipeStepsSchema.parse(proposedOrder(recorded, seen));
    expect(proposed).toEqual(seen);
    expect(recorded[0]?.limits.maxLength).toBe(24);
    expect(proposedOrder(proposed, seen)).toBeUndefined();
  });
});
