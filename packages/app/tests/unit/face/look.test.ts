import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  forgetLook,
  lookStore,
  noteShownInTab,
  reloadShowsLook,
  resetStartOfPage,
  startOfPage,
} from '../../../src/face/app/look.ts';
import { COMPUTER_KEY, LOOK_KEY, OPENS_KEY, STARTING_KEY } from '../../../src/face/app/look-store.ts';

describe('Remove this look', () => {
  test('takes all six names this device keeps away: four in local storage, two in this tab', () => {
    const FACE =
      '<!-- fy face 1 -->\n<title>Garden</title>\n<script type="fy/face">face(() => "<main></main>");</script>';
    expect(lookStore.choose(FACE)).toBe(true);
    lookStore.keepComputer('d1');
    lookStore.markStarting(); // the start mark, and this tab's number
    window.localStorage.setItem(OPENS_KEY, JSON.stringify([Date.now()]));
    noteShownInTab(true);
    const local = [LOOK_KEY, COMPUTER_KEY, STARTING_KEY, OPENS_KEY];
    const tab = ['fy.face.tab.v1', 'fy.face.shown.v1'];
    for (const key of local) expect(window.localStorage.getItem(key)).not.toBeNull();
    for (const key of tab) expect(window.sessionStorage.getItem(key)).not.toBeNull();
    forgetLook();
    for (const key of local) expect(window.localStorage.getItem(key)).toBeNull();
    for (const key of tab) expect(window.sessionStorage.getItem(key)).toBeNull();
  });
});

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
    type === 'navigation' && url !== undefined ? [{ name: url }] : []) as unknown as typeof real;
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
    }) as unknown as typeof real;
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

describe('a reload of a tab in which the look was on the screen', () => {
  const kind = (type: string): void => {
    globalThis.performance.getEntriesByType = ((name: string) =>
      name === 'navigation' ? [{ name: 'https://app.example/d/x/ferrets/y', type }] : []) as unknown as typeof real;
  };

  test('shows the look again; the same tab opened by a link or by a typed address does not', () => {
    noteShownInTab(true);
    kind('reload');
    expect(reloadShowsLook()).toBe(true);
    kind('navigate');
    expect(reloadShowsLook()).toBe(false);
    kind('back_forward');
    expect(reloadShowsLook()).toBe(false);
    noteShownInTab(false);
  });

  test('a reload of a tab whose look was away (or off) does not', () => {
    kind('reload');
    noteShownInTab(false);
    expect(reloadShowsLook()).toBe(false);
  });

  test('a page that cannot read its navigation entry never shows the look by a reload', () => {
    noteShownInTab(true);
    globalThis.performance.getEntriesByType = (() => {
      throw new Error('no');
    }) as unknown as typeof real;
    expect(reloadShowsLook()).toBe(false);
    noteShownInTab(false);
  });
});
