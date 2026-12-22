import { describe, expect, it } from 'bun:test';
import { lazyFerret } from '../../../src/ui/ferret/lazy-ferret.tsx';
import { mount } from '../../support/dom.ts';

describe('the lazy Ferret', () => {
  it('draws the empty box, and throws nothing into the page, when its chunk fails to load', async () => {
    const Ferret = lazyFerret(() => Promise.reject(new Error('Failed to fetch dynamically imported module')));
    const view = await mount(<Ferret pose="cheer" size={200} />);
    try {
      const box = view.container.querySelector('svg.fy-mascot');
      expect(box?.getAttribute('aria-hidden')).toBe('true');
      expect(box?.children.length).toBe(0);
    } finally {
      await view.unmount();
    }
  });
});
