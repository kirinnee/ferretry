/**
 * "As of 3:42 PM PST": said only for a held body older than 10 s that no live answer has replaced. No spinner.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { StaleMark, STALE_AFTER_MS, staleMarkGrace, staleMarkText } from '../../../src/ui/stale-mark.tsx';
import { useState } from 'react';
import { ensureDom, interact, mount } from '../../../src/testing/index.ts';

ensureDom();

const clock = { timeZone: 'America/Los_Angeles', locale: 'en-US' } as const;
// 2026-12-06 23:42:00 UTC = 3:42 PM PST
const SAVED = Date.UTC(2026, 11, 6, 23, 42, 0);

afterEach(() => {
  document.body.innerHTML = '';
});

describe('staleMarkText', () => {
  test('says nothing at exactly the threshold', () => {
    expect(staleMarkText({ savedAt: SAVED, now: SAVED + STALE_AFTER_MS, refreshed: false }, clock)).toBeNull();
  });

  test("says when it was last confirmed at 11 s, in the viewer's zone, the zone named", () => {
    expect(staleMarkText({ savedAt: SAVED, now: SAVED + 11_000, refreshed: false }, clock)).toBe('As of 3:42 PM PST');
  });

  test('says nothing once a live answer has landed, however old the held body was', () => {
    expect(staleMarkText({ savedAt: SAVED, now: SAVED + 3_600_000, refreshed: true }, clock)).toBeNull();
  });
});

const later = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

describe('StaleMark', () => {
  test('a computer is connected until it has been silent a while: the mark of a held body waits for the grace, and goes when the answer lands', async () => {
    const was = staleMarkGrace.ms;
    staleMarkGrace.ms = 15;
    try {
      const props = { savedAt: SAVED, now: SAVED + 3_600_000, clock };
      const view = await mount(<StaleMark {...props} refreshed={false} />);
      expect(view.container.querySelector('[data-stale-mark]'), 'nothing is said at first').toBeNull();
      await later(30);
      expect(view.container.querySelector('[data-stale-mark]')?.textContent).toBe('As of 3:42 PM PST');
      view.unmount();
      // An answer inside the grace: the mark was never drawn, so nothing moved.
      let answer: () => void = () => undefined;
      const Held = () => {
        const [refreshed, setRefreshed] = useState(false);
        answer = () => setRefreshed(true);
        return <StaleMark {...props} refreshed={refreshed} />;
      };
      const quick = await mount(<Held />);
      await interact(() => answer());
      await later(30);
      expect(quick.container.querySelector('[data-stale-mark]')).toBeNull();
      quick.unmount();
    } finally {
      staleMarkGrace.ms = was;
    }
  });

  test('time the page was away is no silence: the grace begins anew when the page is seen again', async () => {
    const was = staleMarkGrace.ms;
    staleMarkGrace.ms = 40;
    const state = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const see = async (value: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
      await interact(() => document.dispatchEvent(new Event('visibilitychange')));
    };
    try {
      const props = { savedAt: SAVED, now: SAVED + 3_600_000, clock };
      const view = await mount(<StaleMark {...props} refreshed={false} />);
      await later(25);
      await see('hidden');
      await later(40);
      expect(
        view.container.querySelector('[data-stale-mark]'),
        'a timer that runs out while hidden says nothing',
      ).toBeNull();
      await see('visible');
      await later(25);
      expect(view.container.querySelector('[data-stale-mark]'), 'back in sight: the grace begins again').toBeNull();
      await later(40);
      expect(view.container.querySelector('[data-stale-mark]')?.textContent).toBe('As of 3:42 PM PST');
      view.unmount();
    } finally {
      staleMarkGrace.ms = was;
      if (state === undefined) Reflect.deleteProperty(document, 'visibilityState');
      else Object.defineProperty(document, 'visibilityState', state);
    }
  });

  test('draws nothing at 9 s and the mark at 11 s, and never a spinner', async () => {
    const was = staleMarkGrace.ms;
    staleMarkGrace.ms = 0;
    const young = await mount(<StaleMark savedAt={SAVED} now={SAVED + 9_000} refreshed={false} clock={clock} />);
    expect(young.container.querySelector('[data-stale-mark]')).toBeNull();
    young.unmount();
    const old = await mount(<StaleMark savedAt={SAVED} now={SAVED + 11_000} refreshed={false} clock={clock} />);
    await later(20);
    expect(old.container.querySelector('[data-stale-mark]')?.textContent).toBe('As of 3:42 PM PST');
    expect(old.container.querySelector('svg, [role="progressbar"], [data-spinner]')).toBeNull();
    old.unmount();
    staleMarkGrace.ms = was;
  });
});
