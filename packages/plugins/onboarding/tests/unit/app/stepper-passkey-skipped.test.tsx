/**
 * A MACHINE THAT ASKS NO PASSKEY (a test instance, `GET /v1/health` `testInstance`) has no Passkey step on its first-run
 * rail: it is never "up next" and never offers "Add a passkey", even though the machine has no passkey. A machine that
 * does ask one is unchanged.
 */
import { describe, expect, it } from 'bun:test';
import { deriveSteps, type StepperFacts } from '../../../app/features/stepper/stepper-model.ts';
import { StepperHarness } from './stepper-harness.tsx';
import { mount } from '../support/dom.ts';

const FRESH: StepperFacts = { passkey: false, name: false, setup: false, project: false };

describe('the stepper model on a passkey-skipping machine', () => {
  it('leaves the Passkey step out, so the Name step is the one to do', () => {
    const steps = deriveSteps(FRESH, true).map(step => `${step.id}:${step.state}`);
    expect(steps).toEqual(['pair:done', 'name:current', 'setup:next', 'project:next']);
  });

  it('keeps the Passkey step, up next, when passkeys are not skipped', () => {
    expect(deriveSteps(FRESH, false).map(step => `${step.id}:${step.state}`)).toEqual([
      'pair:done',
      'passkey:current',
      'name:next',
      'setup:next',
      'project:next',
    ]);
  });
});

describe('the stepper on a machine with no passkey', () => {
  it('asks for none when the machine skips passkeys: no Passkey step, nothing "up next" for it', async () => {
    const harness = StepperHarness.answering({ passkey: false, name: false, setup: false, project: false });
    const view = await mount(<harness.Component skipsPasskey />);
    await harness.settle();
    const items = [...view.container.querySelectorAll('[data-step]')].map(
      item => `${item.getAttribute('data-step')}:${item.getAttribute('data-state')}`,
    );
    expect(items).toEqual(['pair:done', 'name:current', 'setup:next', 'project:next']);
    expect(view.container.textContent).not.toContain('Passkey');
    await view.unmount();
  });

  it('still asks for one when the machine does not skip passkeys', async () => {
    const harness = StepperHarness.answering({ passkey: false, name: false, setup: false, project: false });
    const view = await mount(<harness.Component skipsPasskey={false} />);
    await harness.settle();
    const items = [...view.container.querySelectorAll('[data-step]')].map(
      item => `${item.getAttribute('data-step')}:${item.getAttribute('data-state')}`,
    );
    expect(items).toEqual(['pair:done', 'passkey:current', 'name:next', 'setup:next', 'project:next']);
    expect(view.container.textContent).toContain('Passkey — up next');
    await view.unmount();
  });
});
