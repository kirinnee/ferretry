import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { resetStartOfPage, startOfPage } from '../../../src/face/app/look.ts';

/** `/look` is the way out of a broken look: it counts by the address the DOCUMENT was loaded with, not by where the router is by now. */

const real = globalThis.performance.getEntriesByType;
const pathBefore = globalThis.location?.pathname ?? '/';
type WithDom = { happyDOM?: { setURL?: (url: string) => void } };
const setLocation = (path: string): void => (globalThis as WithDom).happyDOM?.setURL?.(`https://app.example${path}`);

beforeEach(() => resetStartOfPage());
afterEach(() => {
  globalThis.performance.getEntriesByType = real;
  setLocation(pathBefore);
  resetStartOfPage();
});

const navigationEntry = (url: string | undefined): void => {
  globalThis.performance.getEntriesByType = ((type: string) =>
    type === 'navigation' && url !== undefined ? [{ name: url }] : []) as typeof real;
};

describe('the page loaded at /look', () => {
  test('is the Normal look even when the router has already moved on to another address', () => {
    navigationEntry('https://app.example/look');
    expect(startOfPage('/d/some-computer')).toEqual({ mode: 'normal', note: 'address' });
  });

  test('without a navigation entry the address of the page itself is used', () => {
    navigationEntry(undefined);
    setLocation('/look');
    if (globalThis.location?.pathname !== '/look') return; // a test host that cannot move its address
    expect(startOfPage('/d/some-computer')).toEqual({ mode: 'normal', note: 'address' });
  });

  test('a navigation entry that cannot be read falls back to the address of the page', () => {
    globalThis.performance.getEntriesByType = (() => {
      throw new Error('no');
    }) as typeof real;
    setLocation('/look');
    if (globalThis.location?.pathname !== '/look') return;
    expect(startOfPage('/d/some-computer')).toEqual({ mode: 'normal', note: 'address' });
  });

  test.each(['/look/', '/app/look', '/app/look/'])('%s is the way back too', path => {
    navigationEntry(`https://app.example${path}`);
    expect(startOfPage('/d/some-computer')).toEqual({ mode: 'normal', note: 'address' });
  });

  test('a page loaded elsewhere is not the Normal look by the address', () => {
    navigationEntry('https://app.example/d/some-computer');
    expect(startOfPage('/d/some-computer')).not.toEqual({ mode: 'normal', note: 'address' });
  });
});
