/** The row of answers over the message box says itself whether they fit, each in one line; when they do not, it takes no room and no press. */
import { describe, expect, it } from 'bun:test';
import { ensureDom, mount } from '@ferretry/app/testing';
import { useState } from 'react';
import { DockAnswers } from '../../../../app/features/agenda/dock-answers.tsx';

ensureDom();

/** Widths as a browser would give them: a letter is 8 px, a button is `room`. */
const withWidths = async (room: () => number, run: () => Promise<void>): Promise<void> => {
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
  const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.className === 'fy-dock-answer__label' ? (this.textContent ?? '').length * 8 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: room });
  try {
    await run();
  } finally {
    for (const [name, kept] of [
      ['scrollWidth', scroll],
      ['clientWidth', client],
    ] as const)
      if (kept === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
      else Object.defineProperty(HTMLElement.prototype, name, kept);
  }
};
const Row = ({ labels }: { readonly labels: readonly string[] }) => {
  const [fits, setFits] = useState(true);
  return (
    <DockAnswers
      choices={labels.map(label => ({ key: label, label, onPress: () => undefined }))}
      disabled={false}
      fits={fits}
      onFits={setFits}
      pressed={null}
    />
  );
};

describe('the answers over the message box', () => {
  it('stand there while every label fits, and give way when one does not; a shorter set brings them back', async () => {
    await withWidths(
      () => 100,
      async () => {
        const view = await mount(<Row labels={['January', 'March']} />);
        const row = () => view.container.querySelector<HTMLElement>('.fy-dock-answers');
        expect(row()?.getAttribute('data-dock-place')).toBe('answers');
        await view.render(<Row labels={['January', 'In the week after Easter']} />);
        expect(row()?.hasAttribute('data-dock-place')).toBe(false);
        expect(row()?.hasAttribute('inert')).toBe(true);
        expect(view.container.querySelector('[data-answer]')).toBeNull();
        await view.render(<Row labels={['January', 'April']} />);
        expect(row()?.getAttribute('data-dock-place')).toBe('answers');
        expect(row()?.hasAttribute('inert')).toBe(false);
        await view.unmount();
      },
    );
  });
});
