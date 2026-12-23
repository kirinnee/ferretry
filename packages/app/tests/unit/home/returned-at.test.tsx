import { describe, expect, test } from 'bun:test';
import { ANSWERED_NOW_MS, answeredNow } from '../../../src/home/computer-back.ts';
import { useReturnedAt } from '../../../src/home/returned-at.ts';
import { interact, mount } from '../../support/dom.ts';

describe('an answer of now', () => {
  test('is one read well within ten seconds, and never one that was not read', () => {
    expect(answeredNow(undefined, 1_000)).toBe(false);
    expect(answeredNow(1_000, 1_000)).toBe(true);
    expect(answeredNow(1_000, 1_000 + ANSWERED_NOW_MS)).toBe(true);
    expect(answeredNow(1_000, 1_001 + ANSWERED_NOW_MS)).toBe(false);
    // A read that landed after the moment asked about is of now.
    expect(answeredNow(5_000, 1_000)).toBe(true);
  });
});

describe('when a place was brought back', () => {
  test('is when it opened, and moves when the tab is shown again', async () => {
    let at = 1_000;
    const seen: number[] = [];
    function Probe() {
      seen.push(useReturnedAt(() => at));
      return null;
    }
    const view = await mount(<Probe />);
    try {
      expect(seen.at(-1)).toBe(1_000);
      at = 90_000;
      await interact(async () => void document.dispatchEvent(new Event('visibilitychange')));
      expect(seen.at(-1)).toBe(90_000);
    } finally {
      await view.unmount();
    }
  });
});
