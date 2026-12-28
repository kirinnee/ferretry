import { describe, expect, it } from 'bun:test';
import { ItemNumber } from '../../../src/ui/item-number.tsx';
import { mount } from '../../support/dom.ts';

describe('the small pale number beside a title', () => {
  it('draws the text it is given, marks its kind, and is no button and no link', async () => {
    const { container } = await mount(<ItemNumber kind="ask" text="^A12" />);
    const number = container.querySelector('[data-item-number]') as HTMLElement;
    expect(number.textContent).toBe('^A12');
    expect(number.dataset.itemNumber).toBe('ask');
    expect(number.className).toBe('fy-item-number');
    expect(number.closest('a, button')).toBeNull();
  });

  it('keeps a class of the page that places it, beside its own', async () => {
    const { container } = await mount(<ItemNumber className="fy-board-detail__id" kind="task" text="&F3" />);
    expect((container.querySelector('[data-item-number]') as HTMLElement).className).toBe(
      'fy-item-number fy-board-detail__id',
    );
  });
});
