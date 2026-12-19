import { describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { StepWait } from '../../../app/features/project-setup/step-wait.tsx';
import {
  clonePhaseWords,
  ELAPSED_AFTER_MS,
  STILL_WORKING,
  STILL_WORKING_AFTER_MS,
  waitNotice,
} from '../../../app/features/project-setup/wait-rules.ts';

const later = (ms: number): Promise<void> => interact(() => new Promise<void>(resolve => setTimeout(resolve, ms)));

describe('the wait rules', () => {
  it('say nothing until 5 s, then the seconds, then "still working" at 30 s', () => {
    expect(waitNotice(0)).toEqual({ stillWorking: false });
    expect(waitNotice(ELAPSED_AFTER_MS - 1)).toEqual({ stillWorking: false });
    expect(waitNotice(ELAPSED_AFTER_MS)).toEqual({ seconds: 5, stillWorking: false });
    expect(waitNotice(STILL_WORKING_AFTER_MS - 1)).toEqual({ seconds: 29, stillWorking: false });
    expect(waitNotice(STILL_WORKING_AFTER_MS)).toEqual({ seconds: 30, stillWorking: true });
  });

  it("names a clone's phases in git's words, and anything else as plain working", () => {
    expect(clonePhaseWords('receiving')).toBe('Receiving objects');
    expect(clonePhaseWords('checkout')).toBe('Checking out files');
    expect(clonePhaseWords('done')).toBe('Working');
  });
});

describe('StepWait', () => {
  const gate = { delay: 30, min: 80, fade: 10 };

  it('draws a loader that was never visible away at once, but holds one that was for its minimum', async () => {
    const quick = await mount(<StepWait active label="Looking…" gate={gate} />);
    expect(quick.container.querySelector('[data-step-wait]')).not.toBeNull();
    await quick.render(<StepWait active={false} label="Looking…" gate={gate} />);
    await later(10);
    expect(quick.container.querySelector('[data-step-wait]')).toBeNull();
    await quick.unmount();

    const slow = await mount(<StepWait active label="Looking…" gate={gate} />);
    await later(60);
    await slow.render(<StepWait active={false} label="Looking…" gate={gate} />);
    expect(slow.container.querySelector('[data-step-wait]')).not.toBeNull();
    await later(200);
    expect(slow.container.querySelector('[data-step-wait]')).toBeNull();
    await slow.unmount();
  });

  it('adds the seconds after 5 s and "still working" after 30 s, by the clock it is given', async () => {
    let clock = 0;
    const now = () => clock;
    const mounted = await mount(
      <StepWait active label="Looking…" detail="3 folders" now={now} tickMs={5} gate={gate} />,
    );
    expect(mounted.container.querySelector('[data-step-wait-elapsed]')).toBeNull();
    clock = 6_000;
    await later(30);
    expect(mounted.container.querySelector('[data-step-wait-elapsed]')?.textContent).toBe('6 s');
    expect(mounted.container.querySelector('[data-step-wait-still]')).toBeNull();
    clock = 31_000;
    await later(30);
    expect(mounted.container.querySelector('[data-step-wait-still]')?.textContent).toBe(STILL_WORKING);
    expect(mounted.container.querySelector('[data-step-wait-detail]')?.textContent).toBe('3 folders');
    await mounted.unmount();
  });
});
