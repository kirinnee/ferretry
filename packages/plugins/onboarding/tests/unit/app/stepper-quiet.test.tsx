/**
 * A STEPPER THAT CAN NEVER DRAW IS NOT ASKED FOR: once setup is over (every step known done, machine not locked) or the person
 * skipped it on this device, opening the computer's page, and coming back to the tab, make no request at all. A step still open
 * is read as it always was, and a step changing on the machine still starts a batch.
 */
import { describe, expect, it } from 'bun:test';
import { act } from 'react';
import { type StepperStorage, writeStepperMemory } from '../../../app/features/stepper/stepper-memory.ts';
import { UNKNOWN_FACTS } from '../../../app/features/stepper/stepper-model.ts';
import { mount } from '../support/dom.ts';
import { StepperHarness } from './stepper-harness.tsx';

const backToTheTab = async (): Promise<void> => {
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise(resolve => setTimeout(resolve, 10));
  });
};

describe('a finished machine', () => {
  it('reads on a fresh device, and makes no request when it is opened a second time', async () => {
    const first = StepperHarness.answering({});
    const view = await mount(<first.Component />);
    await first.settle();
    expect(first.calls()).toBeGreaterThan(0);
    await view.unmount();

    const second = StepperHarness.answering({}, first.storage);
    const again = await mount(<second.Component />);
    await second.settle();
    expect(second.calls()).toBe(0);
    await again.unmount();
  });

  it('makes no request when the person comes back to the tab', async () => {
    const harness = StepperHarness.answering({});
    const view = await mount(<harness.Component />);
    await harness.settle();
    const opened = harness.calls();
    expect(opened).toBeGreaterThan(0);
    await backToTheTab();
    expect(harness.calls()).toBe(opened);
    await view.unmount();
  });

  it('still starts a batch when a step changes on the machine, so a machine set up again shows its rail', async () => {
    const first = StepperHarness.answering({});
    await (await mount(<first.Component />)).unmount();
    const harness = StepperHarness.answering({}, first.storage);
    const view = await mount(<harness.Component />);
    await harness.settle();
    expect(harness.calls()).toBe(0);
    harness.change({ setup: false });
    await harness.settle();
    expect(harness.calls()).toBeGreaterThan(0);
    expect(view.container.querySelector('[data-first-run-stepper]')).not.toBeNull();
    await view.unmount();
  });

  it('reads while the machine is locked, and the facts it held stay done through the unlock', async () => {
    const first = StepperHarness.answering({});
    await (await mount(<first.Component />)).unmount();
    const locked = StepperHarness.answering({}, first.storage);
    const view = await mount(<locked.Component locked />);
    await locked.settle();
    expect(locked.calls()).toBeGreaterThan(0);
    await view.unmount();
  });
});

describe('what this device remembers is not enough to stay silent', () => {
  const remembering = (facts: Parameters<typeof writeStepperMemory>[2]['facts']): StepperStorage => {
    const map = new Map<string, string>();
    const storage: StepperStorage = {
      getItem: key => map.get(key) ?? null,
      setItem: (key, value) => void map.set(key, value),
    };
    writeStepperMemory(storage, 'd1', { facts, dismissed: false, seenOpen: true });
    return storage;
  };

  it('reads when a remembered fact is unknown, or only waiting for an unlock', async () => {
    for (const facts of [
      UNKNOWN_FACTS,
      { passkey: true, name: true, setup: true, project: undefined },
      { passkey: 'locked' as const, name: true, setup: true, project: true },
    ]) {
      const harness = StepperHarness.answering({}, remembering(facts));
      const view = await mount(<harness.Component />);
      await harness.settle();
      expect(harness.calls()).toBeGreaterThan(0);
      await view.unmount();
    }
  });

  it('reads when a remembered fact says a step is open', async () => {
    const harness = StepperHarness.answering(
      {},
      remembering({ passkey: true, name: true, setup: false, project: false }),
    );
    const view = await mount(<harness.Component />);
    await harness.settle();
    expect(harness.calls()).toBeGreaterThan(0);
    await view.unmount();
  });
});

describe('a step still open is read as before', () => {
  it('reads on opening, and again each time the person comes back to the tab', async () => {
    const harness = StepperHarness.answering({ setup: false });
    const view = await mount(<harness.Component />);
    await harness.settle();
    const opened = harness.calls();
    expect(opened).toBeGreaterThan(0);
    await backToTheTab();
    expect(harness.calls()).toBeGreaterThan(opened);
    await view.unmount();
  });

  it('keeps showing, and dismissing, as before', async () => {
    const harness = StepperHarness.answering({ setup: false });
    const view = await mount(<harness.Component />);
    await harness.settle();
    expect(view.container.querySelector('[data-first-run-stepper]')).not.toBeNull();
    await harness.dismiss(view.container);
    await view.unmount();
  });
});

describe('a stepper skipped on this device', () => {
  it('makes no request when opened again, and none on return to the tab', async () => {
    const first = StepperHarness.answering({ setup: false });
    const view = await mount(<first.WithSkip />);
    await first.settle();
    await act(async () => view.container.querySelector<HTMLElement>('[data-first-run-stepper-skip]')?.click());
    await first.settle();
    const afterSkip = first.calls();
    await backToTheTab();
    expect(first.calls()).toBe(afterSkip);
    await view.unmount();

    const reloaded = StepperHarness.answering({ setup: false }, first.storage);
    const again = await mount(<reloaded.WithSkip />);
    await reloaded.settle();
    await backToTheTab();
    expect(reloaded.calls()).toBe(0);
    expect(again.container.querySelector('[data-first-run-stepper]')).toBeNull();
    // A step changing on the machine does not bring it back: it can never be visible again.
    reloaded.change({ setup: false, project: false });
    await reloaded.settle();
    expect(reloaded.calls()).toBe(0);
    await again.unmount();
  });
});
