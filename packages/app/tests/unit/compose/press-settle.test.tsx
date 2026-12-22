/**
 * THE MAIN BUTTON'S SETTLING TIME (`use-press-settle.ts`): a POINTER press (`click.detail > 0`) on a page's main button counts only once the
 * page has been on screen for 500 ms, counted from the first painted frame after its own content is there; the page just left is where the
 * second tap of a double tap was meant for. A keyboard or screen-reader activation (`detail` 0) is never held, a page drawn again does not
 * start the time again, a new page does, and a page under its loading cover has not started it. A focused footer button gives its focus to the
 * heading when the page changes, so a second Enter reaches nothing.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { StepPageFrame } from '../../../src/compose/step-page-frame.tsx';

let mounted: Mounted | undefined;
/** The settling time of use-press-settle.ts. */
const PRESS_SETTLE_MS = 500;

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const wait = (ms: number): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, ms)));

const page = (options: {
  readonly page: string;
  readonly covered?: boolean;
  readonly settle?: boolean;
  readonly onNext: () => void;
  readonly title?: string;
}) => (
  <StepPageFrame
    title={options.title ?? 'Connect this device?'}
    page={options.page}
    covered={options.covered === true}
    settle={options.settle !== false}
    next={{ label: 'Connect', onClick: options.onNext }}
  >
    <p>body</p>
  </StepPageFrame>
);

const main = (): HTMLButtonElement =>
  must(mounted?.container.querySelector<HTMLButtonElement>('[data-step-next]'), 'the main button');
/** A real pointer press: a click with `detail` 1, as a mouse or a finger makes. */
const tap = () =>
  interact(() => {
    main().dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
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
