import { describe, expect, test } from 'bun:test';
import { HomeCard, NeedLine } from '../../../src/home/home-parts.tsx';
import { NEEDS_VISIBLE, NeedsBoard, type NeedTone, useNeedsFold } from '../../../src/home/needs-board.tsx';
import { interact, mount } from '../../support/dom.ts';

/** The lines in the page's order: a letter, how loud it is, and whether it may never fold. */
type Line = readonly [name: string, tone: NeedTone, keep?: true];

function More() {
  const fold = useNeedsFold();
  return fold === undefined ? null : (
    <button onClick={fold.toggle} type="button">
      {fold.open ? 'Show fewer' : `Show ${String(fold.more)} more`}
    </button>
  );
}
const page = (lines: readonly Line[]) => (
  <NeedsBoard>
    <HomeCard title="Needs you">
      {lines.map(([name, tone, keep]) => (
        <NeedLine icon={null} keep={keep === true} key={name} title={name} tone={tone} why="">
          <span />
        </NeedLine>
      ))}
      <More />
    </HomeCard>
  </NeedsBoard>
);
const standing = (root: HTMLElement): string =>
  [...root.querySelectorAll<HTMLElement>('.fy-need')]
    .filter(line => !line.hidden)
    .map(line => line.querySelector('.fy-need__title')?.textContent)
    .join('');

const BUSY: readonly Line[] = [
  ['a', 'accent'],
  ['b', 'accent'],
  ['c', 'accent'],
  ['d', 'accent'],
  ['e', 'accent'],
  ['F', 'err'],
  ['g', 'warn'],
  ['H', 'warn', true],
  ['i', 'quiet'],
];

describe('a line of "Needs you"', () => {
  test('shows the words of its title and its reason, not their marks', async () => {
    const view = await mount(
      <NeedLine icon={null} title="**Ship** the `relay`" tone="accent" why="It is _ready_">
        <span />
      </NeedLine>,
    );
    expect(view.container.querySelector('.fy-need__title')?.textContent).toBe('Ship the relay');
    expect(view.container.querySelector('.fy-need__why')?.textContent).toBe('It is ready');
    await view.unmount();
  });
});

describe('a busy "Needs you"', () => {
  test('keeps the loudest lines in the page’s order, and never folds one that must stay', async () => {
    const view = await mount(page(BUSY));
    expect(standing(view.container)).toBe('abcdFH');
    expect(standing(view.container)).toHaveLength(NEEDS_VISIBLE);
    const button = view.container.querySelector('button');
    expect(button?.textContent).toBe('Show 3 more');
    await interact(() => button?.click());
    expect(standing(view.container)).toBe('abcdeFgHi');
    expect(button?.textContent).toBe('Show fewer');
    await interact(() => button?.click());
    expect(standing(view.container)).toBe('abcdFH');
    await view.unmount();
  });

  test('one line too many is drawn, not hidden behind "Show 1 more"', async () => {
    const view = await mount(page(BUSY.slice(0, NEEDS_VISIBLE + 1)));
    expect(standing(view.container)).toBe('abcdeFg');
    expect(view.container.querySelector('button')).toBeNull();
    await view.unmount();
  });

  test('a line that is settled lets the next one stand', async () => {
    const view = await mount(page(BUSY));
    await view.render(page(BUSY.filter(([name]) => name !== 'a')));
    expect(standing(view.container)).toBe('bcdeFH');
    await view.unmount();
  });
});
