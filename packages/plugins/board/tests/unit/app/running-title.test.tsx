/** The title on the line of a document's version: it stands still where it fits, and runs to its end and back where it does not. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { RunningTitle } from '../../../app/views/detail/running-title.tsx';

ensureDom();

let mounted: Mounted | null = null;
const undo: (() => void)[] = [];
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  for (const each of undo.splice(0)) each();
});

/** This page knows no widths: the words and their place get them by hand. */
const widths = (words: number, place: number): void => {
  const give = (name: 'scrollWidth' | 'clientWidth', px: number): void => {
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => px });
    undo.push(() => {
      if (was === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
      else Object.defineProperty(HTMLElement.prototype, name, was);
    });
  };
  give('scrollWidth', words);
  give('clientWidth', place);
};
const drawn = async (): Promise<HTMLElement> => {
  mounted = await mount(<RunningTitle title="How shall the garden be watered?" />);
  await interact(() => undefined);
  const title = mounted.container.querySelector<HTMLElement>('h2');
  if (title === null) throw new Error('no title');
  return title;
};

describe('a running title', () => {
  it('stands still where it fits', async () => {
    widths(200, 300);
    expect((await drawn()).hasAttribute('data-runs')).toBe(false);
  });

  it('runs as far as its words reach past their place, and holds all of them', async () => {
    widths(400, 300);
    const title = await drawn();
    expect(title.hasAttribute('data-runs')).toBe(true);
    expect(title.style.getPropertyValue('--fy-run-distance')).toBe('108px');
    expect(title.textContent).toBe('How shall the garden be watered?');
  });
});
