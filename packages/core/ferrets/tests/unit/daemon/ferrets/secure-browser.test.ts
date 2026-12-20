import { describe, expect, test } from 'bun:test';
import { effectiveSecureBrowser } from '../../../../daemon/lib/ferrets/secure-browser.ts';

/** What a start's `secureBrowser` is decided to be: it only ever narrows, and only the owner can say otherwise. */
const base = { requested: undefined, parentSecure: false, projectDefault: false, byAgent: false } as const;

describe('the effective secure-browser value of a start', () => {
  test('says nothing when nothing asked for it', () => {
    expect(effectiveSecureBrowser(base)).toBeUndefined();
    expect(effectiveSecureBrowser({ ...base, byAgent: true })).toBeUndefined();
  });

  test('is on when the start asks for it, by anyone', () => {
    expect(effectiveSecureBrowser({ ...base, requested: true })).toBe(true);
    expect(effectiveSecureBrowser({ ...base, requested: true, byAgent: true })).toBe(true);
  });

  test('a helper inherits it from its secure parent whatever the request says, however it is omitted or false', () => {
    for (const requested of [undefined, false, true] as const)
      expect(effectiveSecureBrowser({ ...base, requested, parentSecure: true, byAgent: true })).toBe(true);
  });

  test('the owner takes a secure parent by default and may name false; an agent may not', () => {
    expect(effectiveSecureBrowser({ ...base, parentSecure: true })).toBe(true);
    expect(effectiveSecureBrowser({ ...base, parentSecure: true, requested: false })).toBe(false);
  });

  test("a project's default turns it on for an ordinary start and an agent's, and an agent cannot start below it", () => {
    expect(effectiveSecureBrowser({ ...base, projectDefault: true })).toBe(true);
    for (const requested of [undefined, false] as const)
      expect(effectiveSecureBrowser({ ...base, requested, projectDefault: true, byAgent: true })).toBe(true);
  });

  test("the owner may start below a project's default by saying so, and that is kept; saying nothing takes the default", () => {
    expect(effectiveSecureBrowser({ ...base, requested: false, projectDefault: true })).toBe(false);
    expect(effectiveSecureBrowser({ ...base, requested: undefined, projectDefault: true })).toBe(true);
  });

  test('the owner naming false with no project default gets false, which is kept as said', () => {
    expect(effectiveSecureBrowser({ ...base, requested: false })).toBe(false);
  });
});
