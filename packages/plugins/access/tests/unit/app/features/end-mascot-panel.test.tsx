/**
 * The `end-mascot` panel Access places in Onboarding's `onboarding.end` slot (the picture on "You're set up") is the real cheering
 * ferret, the shared `Ferret` of `@ferretry/app/ui`; the manifest places it in that slot.
 */
import { describe, expect, it } from 'bun:test';
import { EndMascotPanel } from '../../../../app/features/onboarding/end-mascot-panel.tsx';
import manifest from '../../../../manifest.ts';
import { mount, must } from '../../../support/app/dom.ts';
import { runAsync } from '../../../support/app/react.ts';
import { settleUntil } from '../../../support/app/settle.ts';

describe('the end-mascot panel', () => {
  it('draws the cheering ferret, decorative', async () => {
    const screen = await mount(<EndMascotPanel />);
    try {
      // The drawing is a lazy chunk: an empty box of the same size stands in until it arrives.
      const drawn = () => screen.container.querySelector('svg.fy-mascot[data-pose]') !== null;
      await settleUntil(drawn, 'the ferret drawing', runAsync);
      const ferret = must(screen.container.querySelector('svg.fy-mascot'), 'the ferret drawing');
      expect(ferret.getAttribute('data-pose')).toBe('cheer');
      expect(ferret.getAttribute('aria-hidden')).toBe('true');
    } finally {
      await screen.unmount();
    }
  });

  it('is placed in the onboarding.end slot by the manifest', () => {
    const placed = (manifest.ui?.panels ?? []).filter(panel => panel.slot === 'onboarding.end');
    expect(placed.map(panel => panel.id)).toEqual(['end-mascot']);
  });
});
