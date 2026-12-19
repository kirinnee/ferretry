/**
 * THE STEP BAR (onboarding O3): the ‹ Back icon at the start, the words "Step n of m · <label> — next: <label>", one quiet
 * *Finish later* at the end, and a footer that holds ONE primary. Back and Finish later live in the bar and nowhere else; a frame with
 * no bar keeps them in its footer. What is asserted is the document: which controls exist, where, and in what order.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { StepPageFrame } from '../../../src/compose/step-page-frame.tsx';
import { StepProgress, stepProgressText } from '../../../src/compose/step-progress.tsx';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';

const PAGES = [
  { id: 'a', label: 'Connect' },
  { id: 'b', label: 'Sign in' },
  { id: 'c', label: 'Passkey' },
] as const;

const progress = (current: 'a' | 'b' | 'c', nextLabel?: string) =>
  ({
    segments: PAGES,
    current,
    step: PAGES.findIndex(page => page.id === current) + 1,
    of: PAGES.length,
    pages: true,
    ...(nextLabel === undefined ? {} : { nextLabel }),
  }) as const;

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const frame = async (options: { readonly bar?: boolean; readonly quiet?: boolean } = {}) => {
  const calls: string[] = [];
  mounted = await mount(
    <StepPageFrame
      title="Sign in"
      {...(options.bar === false ? {} : { progress: progress('b', 'Passkey') })}
      back={{ onClick: () => calls.push('back') }}
      later={{ onClick: () => calls.push('later') }}
      {...(options.quiet === true ? { quiet: { label: 'Not now', onClick: () => calls.push('quiet') } } : {})}
      next={{ label: 'Sign in to Codex', onClick: () => calls.push('next') }}
    >
      <input data-body-field="" />
    </StepPageFrame>,
  );
  return { c: mounted.container, calls };
};

describe('the step bar', () => {
  it('has Back ONLY in the bar: a 44 x 44 icon button named "Back", never in the action row', async () => {
    const { c, calls } = await frame();
    const back = c.querySelectorAll<HTMLButtonElement>('[data-step-back]');
    expect(back).toHaveLength(1);
    expect(must(back[0], 'back').closest('[data-step-progress]')).not.toBeNull();
    expect(c.querySelector('.fy-spf__actions [data-step-back]')).toBeNull();
    expect(back[0]?.getAttribute('aria-label')).toBe('Back');
    expect(back[0]?.textContent).toBe('');
    expect(back[0]?.className).toContain('fy-sp-progress__back');
    await interact(() => back[0]?.click());
    expect(calls).toEqual(['back']);
  });

  it('has Finish later ONCE, quiet, at the end of the bar and never beside the primary', async () => {
    const { c, calls } = await frame({ quiet: true });
    const later = c.querySelectorAll<HTMLButtonElement>('[data-step-later]');
    expect(later).toHaveLength(1);
    expect(later[0]?.textContent).toBe('Finish later');
    expect(later[0]?.getAttribute('data-variant')).toBe('quiet');
    expect(must(later[0], 'later').closest('[data-step-progress]')).not.toBeNull();
    expect(c.querySelector('.fy-spf__actions [data-step-later]')).toBeNull();
    // The page's own quiet action ("Not now") is a different button and the only other thing in the row.
    const row = [...c.querySelectorAll('.fy-spf__actions button')].map(button => button.textContent);
    expect(row).toEqual(['Not now', 'Sign in to Codex']);
    await interact(() => later[0]?.click());
    expect(calls).toEqual(['later']);
  });

  it('draws ONE primary per page: the footer holds the page act or Next, never two', async () => {
    const { c } = await frame({ quiet: true });
    expect(c.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
    expect(c.querySelectorAll('.fy-spf__actions [data-variant="primary"]')).toHaveLength(1);
    expect(c.querySelectorAll('.fy-spf__actions [data-step-next]')).toHaveLength(1);
  });

  it('puts the keyboard order bar -> content -> actions', async () => {
    const { c } = await frame({ quiet: true });
    const order = [
      '[data-step-back]',
      '[data-step-later]',
      '[data-body-field]',
      '[data-step-quiet]',
      '[data-step-next]',
    ].map(selector => must(c.querySelector(selector), selector));
    for (let index = 1; index < order.length; index += 1)
      expect(order[index - 1]?.compareDocumentPosition(must(order[index], 'next')) ?? 0).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
  });

  it('keeps Back and Later in the footer of a frame with no bar', async () => {
    const { c } = await frame({ bar: false });
    expect(c.querySelectorAll('.fy-spf__actions [data-step-back]')).toHaveLength(1);
    expect(c.querySelectorAll('.fy-spf__actions [data-step-later]')).toHaveLength(1);
    expect(c.querySelector('[data-step-progress]')).toBeNull();
  });

  it('has no Back on the first page (nothing to go back to)', async () => {
    mounted = await mount(<StepProgress {...progress('a', 'Sign in')} later={{ onClick: () => undefined }} />);
    expect(mounted.container.querySelector('[data-step-back]')).toBeNull();
    expect(mounted.container.querySelectorAll('[data-step-later]')).toHaveLength(1);
  });

  it('names every page in the words: "Step n of m · <label> — next: <label>", and no next on the last', async () => {
    expect(stepProgressText(PAGES, 'a', 1, 3, true, 'Sign in')).toBe('Step 1 of 3 · Connect — next: Sign in');
    expect(stepProgressText(PAGES, 'b', 2, 3, true, 'Passkey')).toBe('Step 2 of 3 · Sign in — next: Passkey');
    expect(stepProgressText(PAGES, 'c', 3, 3, true)).toBe('Step 3 of 3 · Passkey');
    mounted = await mount(<StepProgress {...progress('b', 'Passkey')} back={{}} />);
    expect(mounted.container.querySelector('.fy-sp-progress__text')?.textContent).toBe(
      'Step 2 of 3 · Sign in — next: Passkey',
    );
    expect(mounted.container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext')).toBe(
      'Step 2 of 3 · Sign in — next: Passkey',
    );
  });

  it('keeps the old words for a bar whose segments are not pages', () => {
    expect(stepProgressText(PAGES, 'b', 3, 7)).toBe('Sign in · 3 of 7');
  });
});
