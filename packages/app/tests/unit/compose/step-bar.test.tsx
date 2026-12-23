/**
 * THE STEP BAR AND THE FRAME'S EXITS: the bar at the top of every page holds the ‹ Back icon and how far ("n of m"), and is drawn even
 * with no progress (then it is just the Back place), so the heading under it starts at one height on every page. *Skip for now* is
 * ONE quiet button in the actions under the primary, with a line saying what skipping means; a page that has its own quiet answer
 * ("Not now") draws no second one. What is asserted is the document: which controls exist, where, and in what order.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { StepPageFrame } from '../../../src/compose/step-page-frame.tsx';
import { StepProgress } from '../../../src/compose/step-progress.tsx';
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

const frame = async (options: { readonly bar?: boolean; readonly quiet?: boolean; readonly back?: boolean } = {}) => {
  const calls: string[] = [];
  mounted = await mount(
    <StepPageFrame
      title="Sign in"
      {...(options.bar === false ? {} : { progress: progress('b', 'Passkey') })}
      {...(options.back === false ? {} : { back: { onClick: () => calls.push('back') } })}
      later={{ onClick: () => calls.push('later'), means: 'You can do this later in Settings.' }}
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

  it('says how far as "n of m" to the eye and the whole sentence to a screen reader', async () => {
    const { c } = await frame();
    const bar = must(c.querySelector('[role="progressbar"]'), 'the progress bar');
    expect(bar.getAttribute('aria-valuetext')).toBe('Step 2 of 3 · Sign in — next: Passkey');
    const count = must(c.querySelector('.fy-sp-progress__count'), 'the count');
    expect(count.textContent).toBe('2 of 3');
    expect(count.getAttribute('aria-hidden')).toBe('true');
    expect(c.querySelectorAll('[data-segment]')).toHaveLength(3);
  });

  it('is drawn with no progress too, as just the Back place, so the heading never moves', async () => {
    const { c } = await frame({ bar: false });
    const bar = must(c.querySelector('.fy-spf__bar [data-step-progress]'), 'the bar');
    expect(bar.querySelector('[role="progressbar"]')).toBeNull();
    expect(bar.querySelectorAll('[data-step-back]')).toHaveLength(1);
    const first = must(c.querySelector('.fy-spf__stage')?.previousElementSibling, 'what is above the stage');
    expect(first.className).toContain('fy-spf__bar');
  });

  it('has no Back at all on the first page (nothing to go back to), and still keeps its place', async () => {
    const { c } = await frame({ back: false });
    expect(c.querySelector('[data-step-back]')).toBeNull();
    expect(c.querySelector('[data-step-progress]')).not.toBeNull();
  });
});

describe('Skip for now', () => {
  it('is ONE quiet button in the actions, before the primary, with the line about what skipping means under them', async () => {
    const { c, calls } = await frame();
    const later = c.querySelectorAll<HTMLButtonElement>('[data-step-later]');
    expect(later).toHaveLength(1);
    expect(later[0]?.textContent).toBe('Skip for now');
    expect(later[0]?.getAttribute('data-variant')).toBe('quiet');
    expect(must(later[0], 'later').closest('.fy-spf__actions')).not.toBeNull();
    expect(c.querySelector('[data-step-progress] [data-step-later]')).toBeNull();
    expect([...c.querySelectorAll('.fy-spf__actions button')].map(button => button.textContent)).toEqual([
      'Skip for now',
      'Sign in to Codex',
    ]);
    const means = must(c.querySelector('.fy-spf__footer [data-step-later-means]'), 'the line under the buttons');
    expect(means.textContent).toBe('You can do this later in Settings.');
    await interact(() => later[0]?.click());
    expect(calls).toEqual(['later']);
  });

  it('is not drawn when the page has its own quiet answer, and the line goes with it', async () => {
    const { c, calls } = await frame({ quiet: true });
    expect(c.querySelector('[data-step-later]')).toBeNull();
    expect(c.querySelector('[data-step-later-means]')).toBeNull();
    expect([...c.querySelectorAll('.fy-spf__actions button')].map(button => button.textContent)).toEqual([
      'Not now',
      'Sign in to Codex',
    ]);
    await interact(() => c.querySelector<HTMLButtonElement>('[data-step-quiet]')?.click());
    expect(calls).toEqual(['quiet']);
  });

  it('puts the keyboard order bar -> content -> actions', async () => {
    const { c } = await frame();
    const order = ['[data-step-back]', '[data-body-field]', '[data-step-later]', '[data-step-next]'].map(selector =>
      must(c.querySelector(selector), selector),
    );
    for (let index = 1; index < order.length; index += 1)
      expect(order[index - 1]?.compareDocumentPosition(must(order[index], 'next')) ?? 0).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
  });
});

describe('the ferret on the ledge', () => {
  it('is drawn beside the heading only when the page names a pose, and never adds a row', async () => {
    mounted = await mount(
      <StepPageFrame title="Hello" pose="wave" next={{ label: 'Next' }}>
        <p>body</p>
      </StepPageFrame>,
    );
    const head = must(mounted.container.querySelector('.fy-spf__head'), 'the heading row');
    expect(head.querySelector('h1')?.textContent).toBe('Hello');
    expect(head.querySelector('.fy-spf__ferret')).not.toBeNull();
    await mounted.unmount();
    mounted = await mount(
      <StepPageFrame title="Hello" next={{ label: 'Next' }}>
        <p>body</p>
      </StepPageFrame>,
    );
    expect(mounted.container.querySelector('.fy-spf__ferret')).toBeNull();
  });

  it('thinks while the primary is working', async () => {
    mounted = await mount(
      <StepPageFrame title="Working" pose="sit" next={{ label: 'Next', busy: true }}>
        <p>body</p>
      </StepPageFrame>,
    );
    // The ferret's drawing loads by itself; how long that takes is the machine's, so wait for the pose, not for 50 ms.
    const pose = () => mounted?.container.querySelector('.fy-spf__ferret')?.getAttribute('data-pose');
    for (let turns = 0; pose() !== 'think' && turns < 2_000; turns += 1)
      await interact(() => new Promise(resolve => setTimeout(resolve, 5)));
    expect(pose()).toBe('think');
  });
});

describe('the bar alone', () => {
  it('draws the segments and the count with no Back when none is given', async () => {
    mounted = await mount(<StepProgress {...progress('a', 'Sign in')} />);
    expect(mounted.container.querySelector('[data-step-back]')).toBeNull();
    expect(mounted.container.querySelector('.fy-sp-progress__count')?.textContent).toBe('1 of 3');
  });
});

describe('a frame with no ferret keeps its natural height', () => {
  it("is plain (fy-spf--plain) without a pose, and is not with one: the fixed heights are the ferret page's", async () => {
    const draw = async (pose?: 'sit') => {
      mounted = await mount(
        <StepPageFrame title="Where is the project?" {...(pose === undefined ? {} : { pose })} next={{ label: 'Next' }}>
          <p>body</p>
        </StepPageFrame>,
      );
      const root = must(mounted.container.querySelector('[data-step-page]'), 'the frame');
      const plain = root.classList.contains('fy-spf--plain');
      await mounted.unmount();
      mounted = undefined;
      return plain;
    };
    expect(await draw()).toBe(true);
    expect(await draw('sit')).toBe(false);
  });
});

describe('a page with no Back starts the bar at the column edge', () => {
  it('draws no Back place without Back (data-back="no", no side box), and keeps it with Back', async () => {
    mounted = await mount(<StepProgress {...progress('a', 'Sign in')} />);
    const bar = must(mounted.container.querySelector('[data-step-progress]'), 'the bar');
    expect(bar.getAttribute('data-back')).toBe('no');
    expect(bar.querySelector('.fy-sp-progress__side')).toBeNull();
    await mounted.unmount();
    mounted = await mount(<StepProgress {...progress('b', 'Passkey')} back={{ onClick: () => undefined }} />);
    const withBack = must(mounted.container.querySelector('[data-step-progress]'), 'the bar');
    expect(withBack.getAttribute('data-back')).toBe('yes');
    expect(withBack.querySelector('.fy-sp-progress__side [data-step-back]')).not.toBeNull();
  });
});
