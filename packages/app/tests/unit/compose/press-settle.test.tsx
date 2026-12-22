/**
 * THE MAIN BUTTON'S SETTLING TIME (`use-press-settle.ts`): a POINTER press (`click.detail > 0`) on a page's main button counts only once the
 * page has been on screen for 500 ms, counted from the first painted frame after its own content is there; the page just left is where the
 * second tap of a double tap was meant for. A keyboard or screen-reader activation (`detail` 0) is never held, a page drawn again does not
 * start the time again, a new page does, and a page under its loading cover has not started it. A focused footer button gives its focus to the
 * heading when the page changes, so a second Enter reaches nothing.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { holdPageTime } from '../../support/page-time.ts';
import { StepPageFrame } from '../../../src/compose/step-page-frame.tsx';

let mounted: Mounted | undefined;
/** The settling time of use-press-settle.ts. */
const PRESS_SETTLE_MS = 500;

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

ensureDom(); // before the clock: the first DOM registration replaces the global timers
// The page's timers, `Date.now` and `performance.now` are a hand-moved clock: the settle costs no real time.
const time = holdPageTime();
const wait = (ms: number): Promise<void> => interact(() => time.wait(ms));

const page = (options: {
  readonly page: string;
  readonly covered?: boolean;
  readonly settle?: boolean;
  readonly busy?: boolean;
  readonly label?: string;
  readonly onNext: () => void;
  readonly title?: string;
}) => (
  <StepPageFrame
    title={options.title ?? 'Connect this device?'}
    page={options.page}
    covered={options.covered === true}
    settle={options.settle !== false}
    next={{ label: options.label ?? 'Connect', busy: options.busy === true, onClick: options.onNext }}
  >
    <p>body</p>
  </StepPageFrame>
);

const main = (): HTMLButtonElement =>
  must(mounted?.container.querySelector<HTMLButtonElement>('[data-step-next]'), 'the main button');
/** A real pointer press: a click with `detail` 1, as a mouse or a finger makes. */
const tap = (stamp?: number) =>
  interact(() => {
    const click = new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    // The press's own time (what the finger did), which a handler that runs late does not move.
    if (stamp !== undefined) Object.defineProperty(click, 'timeStamp', { value: stamp });
    main().dispatchEvent(click);
  });
/** A keyboard or screen-reader activation: `click()` has `detail` 0. */
const activate = () => interact(() => main().click());

describe('the main button settles before a pointer press counts', () => {
  it('ignores a pointer press at 100 ms and takes one at 600 ms', async () => {
    const taken: string[] = [];
    mounted = await mount(page({ page: 'confirm', onNext: () => taken.push('connect') }));
    await wait(100);
    await tap();
    expect(taken).toEqual([]);
    await wait(PRESS_SETTLE_MS + 100);
    await tap();
    expect(taken).toEqual(['connect']);
  });

  it('a page that opted out (settle=false) is never slowed: a pointer press counts at once', async () => {
    const taken: string[] = [];
    mounted = await mount(page({ page: 'plain', settle: false, onNext: () => taken.push('press') }));
    await tap();
    expect(taken).toEqual(['press']);
  });

  it('never holds a keyboard or screen-reader activation (detail 0), even at once', async () => {
    const taken: string[] = [];
    mounted = await mount(page({ page: 'confirm', onNext: () => taken.push('connect') }));
    await activate();
    expect(taken).toEqual(['connect']);
  });

  it('the frame says when it is settled (data-settled, set on the element): not under a cover, yes after the time, at once for a page that opted out', async () => {
    const onNext = () => undefined;
    const root = () => must(mounted?.container.querySelector('[data-step-page]'), 'the frame');
    mounted = await mount(page({ page: 'confirm', covered: true, onNext }));
    await wait(PRESS_SETTLE_MS + 100);
    expect(root().hasAttribute('data-settled')).toBe(false);
    await mounted.render(page({ page: 'confirm', covered: false, onNext }));
    expect(root().hasAttribute('data-settled')).toBe(false);
    await wait(PRESS_SETTLE_MS + 200);
    expect(root().hasAttribute('data-settled')).toBe(true);
    await mounted.render(page({ page: 'browse', settle: false, onNext }));
    expect(root().hasAttribute('data-settled')).toBe(true);
  });

  it('an ignored press looks like nothing: the button is not disabled, nothing is marked', async () => {
    mounted = await mount(page({ page: 'confirm', onNext: () => undefined }));
    await tap();
    expect(main().disabled).toBe(false);
    expect(main().getAttribute('aria-disabled')).toBeNull();
    expect(mounted.container.querySelector('[aria-busy]')).toBeNull();
  });

  it('a new page starts the time again; the same page drawn again does not', async () => {
    const taken: string[] = [];
    const onNext = () => taken.push('press');
    mounted = await mount(page({ page: 'browse', onNext, title: 'Connect to your computer' }));
    await wait(PRESS_SETTLE_MS + 100);
    // The same page drawn again (new words, same page): the time is not started again, so a press still counts.
    await mounted.render(page({ page: 'browse', onNext, title: 'Connect to your computer.' }));
    await tap();
    expect(taken).toEqual(['press']);
    // A new page: the time starts again, the press at once is the one meant for the page just left.
    await mounted.render(page({ page: 'confirm', onNext }));
    await tap();
    expect(taken).toEqual(['press']);
    await wait(PRESS_SETTLE_MS + 100);
    await tap();
    expect(taken).toEqual(['press', 'press']);
  });

  it('counts from when the page is visible, not from the mount: under a loading cover the time has not started', async () => {
    const taken: string[] = [];
    const onNext = () => taken.push('press');
    mounted = await mount(page({ page: 'ai-tools', covered: true, onNext }));
    // The page's real load takes longer than the settling time; the cover is still up.
    await wait(PRESS_SETTLE_MS + 300);
    await mounted.render(page({ page: 'ai-tools', covered: false, onNext }));
    await wait(100);
    await tap();
    expect(taken).toEqual([]);
    await wait(PRESS_SETTLE_MS + 100);
    await tap();
    expect(taken).toEqual(['press']);
  });

  it('work ending starts the time again: a button that turns into another act in place (Add, then Test) is not pressed by the second tap', async () => {
    const taken: string[] = [];
    const onNext = () => taken.push('press');
    mounted = await mount(page({ page: 'mcp', label: 'Add 1 server', onNext }));
    await wait(PRESS_SETTLE_MS + 100);
    await mounted.render(page({ page: 'mcp', label: 'Add 1 server', busy: true, onNext }));
    // The work ends and the same button now says Test 1 server, on the same page.
    await mounted.render(page({ page: 'mcp', label: 'Test 1 server', busy: false, onNext }));
    await wait(150);
    await tap();
    expect(taken).toEqual([]);
    await wait(PRESS_SETTLE_MS + 100);
    await tap();
    expect(taken).toEqual(['press']);
  });

  it('work that ends in an error leaves a button that counts again after the same time, and the focus does not move', async () => {
    const taken: string[] = [];
    const onNext = () => taken.push('press');
    mounted = await mount(page({ page: 'mcp', label: 'Add 1 server', onNext }));
    await wait(PRESS_SETTLE_MS + 100);
    await interact(() => main().focus());
    await mounted.render(page({ page: 'mcp', label: 'Add 1 server', busy: true, onNext }));
    await mounted.render(page({ page: 'mcp', label: 'Add 1 server', busy: false, onNext }));
    await tap();
    expect(taken).toEqual([]);
    await wait(PRESS_SETTLE_MS + 100);
    await tap();
    expect(taken).toEqual(['press']);
    expect(document.activeElement).toBe(main());
  });

  it('a press made before the page was painted but handled after it is ignored (a blocked thread runs the handler late)', async () => {
    const taken: string[] = [];
    mounted = await mount(page({ page: 'confirm', onNext: () => taken.push('press') }));
    await wait(PRESS_SETTLE_MS + 200);
    // The finger came down at 1 ms on the page's clock, long before this page's paint; the handler only ran now.
    await tap(1);
    expect(taken).toEqual([]);
    // A press made 500 ms after the paint counts.
    await tap();
    expect(taken).toEqual(['press']);
  });

  it('never dead: a time stamp that is 0, not a number, in the future or an epoch time falls back to now', async () => {
    const taken: string[] = [];
    mounted = await mount(page({ page: 'confirm', onNext: () => taken.push('press') }));
    await wait(PRESS_SETTLE_MS + 200);
    for (const stamp of [0, Number.NaN, Number.MAX_SAFE_INTEGER, Date.now()]) await tap(stamp);
    expect(taken).toHaveLength(4);
  });

  it('5 s after the page was painted every press counts, whatever clock its time stamp is on (never dead)', async () => {
    const taken: string[] = [];
    mounted = await mount(page({ page: 'confirm', onNext: () => taken.push('press') }));
    await wait(5200);
    // A time stamp from before the page: on this page's clock it would be early for ever.
    await tap(1);
    expect(taken).toEqual(['press']);
  }, 15_000);

  it('a page never painted counts nothing, and works 500 ms after it is painted (no ceiling)', async () => {
    const taken: string[] = [];
    const onNext = () => taken.push('press');
    mounted = await mount(page({ page: 'confirm', covered: true, onNext }));
    await wait(2000);
    await tap();
    expect(taken).toEqual([]);
    await mounted.render(page({ page: 'confirm', covered: false, onNext }));
    await wait(PRESS_SETTLE_MS + 150);
    await tap();
    expect(taken).toEqual(['press']);
  });

  it('a page change under a focused footer button gives the focus to the heading, so a second Enter lands on nothing', async () => {
    const taken: string[] = [];
    const onNext = () => taken.push('press');
    mounted = await mount(page({ page: 'browse', onNext }));
    await interact(() => main().focus());
    expect(document.activeElement).toBe(main());
    await mounted.render(page({ page: 'confirm', onNext }));
    expect(document.activeElement).toBe(mounted.container.querySelector('h1'));
    expect(document.activeElement).not.toBe(main());
  });
});
