import { describe, expect, it } from 'bun:test';
import { EmptyFerret } from '../../../src/ui/empty-ferret.tsx';
import { mount } from '../../support/dom.ts';

describe('EmptyFerret', () => {
  it('holds its fixed 112 px box, hidden from assistive tech', async () => {
    const view = await mount(<EmptyFerret pose="sleep" />);
    try {
      const box = view.container.querySelector<HTMLElement>('[data-empty-ferret="sleep"]');
      expect(box?.getAttribute('aria-hidden')).toBe('true');
      expect(box?.style.height).toBe('112px');
      expect(box?.querySelector('svg.fy-mascot')?.getAttribute('style')).toContain('height: 112px');
    } finally {
      await view.unmount();
    }
  });

  it('is never two on one screen: the main area wins over a side column, whatever mounts first', async () => {
    const view = await mount(
      <>
        <EmptyFerret aside pose="sleep" />
        <EmptyFerret pose="cheer" />
        <EmptyFerret aside pose="sit" />
      </>,
    );
    try {
      const shown = [...view.container.querySelectorAll('[data-empty-ferret]')].map(each =>
        each.getAttribute('data-empty-ferret'),
      );
      expect(shown).toEqual(['cheer']);
    } finally {
      await view.unmount();
    }
  });
});
