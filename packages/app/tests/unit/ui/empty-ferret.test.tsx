import { describe, expect, it } from 'bun:test';
import { EmptyFerret } from '../../../src/ui/empty-ferret.tsx';
import { mount } from '../../support/dom.ts';

describe('EmptyFerret', () => {
  it('is a fixed box sized by css (card by default, page when asked), hidden from assistive tech', async () => {
    const view = await mount(
      <>
        <EmptyFerret pose="sit" />
        <EmptyFerret aside kind="page" pose="sleep" />
      </>,
    );
    try {
      const boxes = [...view.container.querySelectorAll<HTMLElement>('[data-empty-ferret]')];
      expect(boxes.map(box => box.getAttribute('data-kind'))).toEqual(['card']);
      expect(boxes[0]?.getAttribute('aria-hidden')).toBe('true');
      expect(boxes[0]?.querySelector('svg.fy-mascot')).not.toBeNull();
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
