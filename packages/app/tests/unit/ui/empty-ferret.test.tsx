import { describe, expect, it } from 'bun:test';
import { useState } from 'react';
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
      expect(boxes.map(box => box.getAttribute('data-kind'))).toEqual(['card', 'aside']);
      expect(boxes[0]?.getAttribute('aria-hidden')).toBe('true');
      expect(boxes[0]?.querySelector('svg.fy-mascot')).not.toBeNull();
      // The side column lost: its box stays, so its line does not move, and it is empty.
      expect(boxes[1]?.childElementCount).toBe(0);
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
      const shown = [...view.container.querySelectorAll('[data-empty-ferret] > svg')].map(each =>
        each.parentElement?.getAttribute('data-empty-ferret'),
      );
      expect(shown).toEqual(['cheer']);
    } finally {
      await view.unmount();
    }
  });

  it('has its box in the same task as the line below it, so loading turning to empty never jumps', async () => {
    let turnEmpty = (): void => undefined;
    const seen = Promise.withResolvers<boolean>();
    const line = async (node: HTMLElement | null): Promise<void> => {
      if (node === null) return;
      for (let i = 0; i < 50; i++) await Promise.resolve();
      seen.resolve(node.previousElementSibling?.matches('[data-empty-ferret]') === true);
    };
    function Page() {
      const [empty, setEmpty] = useState(false);
      turnEmpty = () => setEmpty(true);
      return empty ? (
        <>
          <EmptyFerret pose="cheer" />
          <p ref={node => void line(node)}>All done.</p>
        </>
      ) : (
        <p>Reading…</p>
      );
    }
    const view = await mount(<Page />);
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const before = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false; // `act` would run the late effects at once and hide the jump.
    try {
      setTimeout(turnEmpty, 0);
      expect(await seen.promise).toBe(true);
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = before;
      await view.unmount();
    }
  });
});
