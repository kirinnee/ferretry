import { describe, expect, test } from 'bun:test';
import {
  SignInCardSchema,
  SignInOriginSchema,
  SignInPageStepSchema,
  SignInSaveBodySchema,
  SignInSaveOfferSchema,
  SignInWaySchema,
} from '../../../contract/index.ts';

const START = 'https://login.example.com';

describe('the address of a sign-in step', () => {
  for (const origin of [START, 'https://login.example.com:8443', 'http://localhost:4000', 'http://127.0.0.1:4000'])
    test(`${origin} is an exact address`, () => {
      expect(SignInOriginSchema.safeParse(origin).success).toBe(true);
    });

  for (const [text, why] of [
    ['https://login.example.com/', 'a trailing slash'],
    ['https://login.example.com/in?next=/home', 'a path and a query'],
    ['http://login.example.com', 'http on another machine'],
    ['https://sam@login.example.com', 'a username in it'],
    ['https://LOGIN.example.com', 'capital letters, so another string'],
    ['https://login.example.com:443', 'the default port written out'],
    ['login.example.com', 'no scheme'],
    ['javascript:alert(1)', 'a script'],
    ['', 'nothing'],
  ] as const)
    test(`${JSON.stringify(text)} is refused: ${why}`, () => {
      expect(SignInOriginSchema.safeParse(text).success).toBe(false);
    });
});

describe('the way of a site holds names only', () => {
  const way = {
    start: START,
    steps: [
      { origin: START, kind: 'username' },
      { origin: 'https://id.example.net', kind: 'password' },
      { origin: 'https://id.example.net', kind: 'code', codeFrom: 'sms' },
    ],
  };

  test('steps on two addresses and where the code came from', () => {
    expect(SignInWaySchema.parse(way)).toEqual(way as never);
  });

  for (const extra of ['value', 'username', 'path', 'selector', 'label'])
    test(`a step with a ${extra} is refused whole`, () => {
      const steps = [{ origin: START, kind: 'username', [extra]: 'sam@example.com' }];
      expect(SignInWaySchema.safeParse({ start: START, steps }).success).toBe(false);
    });

  test('only a code comes from somewhere', () => {
    const steps = [{ origin: START, kind: 'password', codeFrom: 'app' }];
    expect(SignInWaySchema.safeParse({ start: START, steps }).success).toBe(false);
  });

  test('a way without a step, and one with more than twelve, are no way', () => {
    const step = { origin: START, kind: 'username' };
    expect(SignInWaySchema.safeParse({ start: START, steps: [] }).success).toBe(false);
    expect(SignInWaySchema.safeParse({ start: START, steps: Array.from({ length: 13 }, () => step) }).success).toBe(
      false,
    );
  });
});

describe('what crosses the seam', () => {
  test('a step a person does is never one that takes a value', () => {
    for (const kind of ['phone', 'person'])
      expect(
        SignInPageStepSchema.safeParse({ kind, origin: START, fields: [{ role: 'code', selector: '#a' }] }).success,
      ).toBe(false);
  });

  test('the answer at the end carries no value', () => {
    expect(SignInSaveBodySchema.safeParse({ choice: 'save', name: 'Example', codeFrom: 'app' }).success).toBe(true);
    expect(SignInSaveBodySchema.safeParse({ choice: 'save', password: 'x' }).success).toBe(false);
  });

  test('the words of a pressed button are one short line, or just that one was pressed', () => {
    const offer = {
      uses: [{ role: 'password', origin: START }],
      name: 'Example',
      askCodeFrom: false,
      until: '2026-12-27T08:00:00.000Z',
    };
    const ok = (pressed: unknown): boolean => SignInSaveOfferSchema.safeParse({ ...offer, pressed }).success;
    expect([ok(true), ok('Not now'), ok('x'.repeat(40))]).toEqual([true, true, true]);
    for (const bad of ['x'.repeat(41), 'Not\nnow', 'Not\u202enow', 'Not\u2028now', 'Not\u2029now', ''])
      expect(ok(bad)).toBe(false);
  });

  test('the question names one address for each kept value, and they may differ', () => {
    const offer = (uses: unknown) =>
      SignInSaveOfferSchema.safeParse({ uses, name: 'Example', askCodeFrom: false, until: '2026-12-27T08:00:00.000Z' });
    const username = { role: 'username', origin: START };
    expect(offer([username, { role: 'password', origin: 'https://id.example.net' }]).success).toBe(true);
    expect(offer([]).success).toBe(false);
    expect(offer([username, { role: 'username', origin: 'https://id.example.net' }]).success).toBe(false);
    expect(offer([{ role: 'code', origin: START }]).success).toBe(false);
  });

  test('where it landed is an exact address too', () => {
    const offer = { uses: [{ role: 'password', origin: START }], name: 'Example', askCodeFrom: false };
    const until = '2026-12-27T08:00:00.000Z';
    expect(SignInSaveOfferSchema.safeParse({ ...offer, until, landed: 'https://app.example.com' }).success).toBe(true);
    expect(SignInSaveOfferSchema.safeParse({ ...offer, until, landed: 'https://app.example.com/home' }).success).toBe(
      false,
    );
  });

  test('the number for the phone is digits only', () => {
    const card = { start: START, mode: 'steps', phase: 'person', steps: [] };
    expect(SignInCardSchema.safeParse({ ...card, number: '42' }).success).toBe(true);
    expect(SignInCardSchema.safeParse({ ...card, number: 'call 0800' }).success).toBe(false);
    expect(SignInCardSchema.safeParse({ ...card, number: '1234' }).success).toBe(false);
  });

  test('a card can not carry a typed value beside a step', () => {
    const card = {
      start: START,
      mode: 'all',
      phase: 'ask',
      steps: [{ origin: START, kind: 'password', state: 'now' }],
    };
    expect(SignInCardSchema.safeParse(card).success).toBe(true);
    const typed = { ...card, steps: [{ origin: START, kind: 'password', state: 'now', value: 'x' }] };
    expect(SignInCardSchema.safeParse(typed).success).toBe(false);
  });
});
