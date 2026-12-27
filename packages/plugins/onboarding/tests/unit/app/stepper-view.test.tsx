import { describe, expect, it } from 'bun:test';
import { act } from 'react';
import { StepperView } from '../../../app/features/stepper/stepper-view.tsx';
import { deriveSteps, lineSteps, type StepperFacts } from '../../../app/features/stepper/stepper-model.ts';
import { StepperHarness } from './stepper-harness.tsx';
import { mount, must } from '../support/dom.ts';

const ALL: StepperFacts = { passkey: true, name: true, setup: true, project: true };

describe('the stepper view', () => {
  it('the card keeps the breathing dots the owner asked for and draws no glow (the glow read as a grey smudge behind the title); the line draws none', async () => {
    const card = await mount(
      <StepperView onDismiss={() => undefined} steps={deriveSteps({ ...ALL, setup: false, project: false })} />,
    );
    const living = card.container.querySelector('[data-living-background]');
    expect(living, 'the card has the living background').not.toBeNull();
    expect(living?.querySelector('.fy-lb-grid'), 'with the dots').not.toBeNull();
    expect(living?.querySelector('.fy-lb-glow'), 'and no glow').toBeNull();
    await card.unmount();
    const line = await mount(<StepperView onDismiss={() => undefined} steps={deriveSteps(ALL)} />);
    expect(line.container.querySelector('[data-living-background]')).toBeNull();
    await line.unmount();
  });

  it('holds the page as ONE card only while Setup is open: a title, the steps, one sentence under the step to do, one filled button, Skip for now quiet under it', async () => {
    const skipped: string[] = [];
    const view = await mount(
      <StepperView
        action={{ label: 'Continue setup', run: () => undefined }}
        onDismiss={() => undefined}
        onSkip={() => skipped.push('x')}
        steps={deriveSteps({ ...ALL, name: false, setup: false, project: false })}
      />,
    );
    const root = view.container;
    expect(root.querySelector('[data-form="card"]')).not.toBeNull();
    expect(root.querySelector('h2')?.textContent).toBe('Get this computer ready');
    expect([...root.querySelectorAll('[data-first-run-stepper-sentence]')].map(node => node.textContent)).toEqual([
      'What this computer is called on your devices.',
    ]);
    expect(root.querySelectorAll('button[data-variant="primary"]')).toHaveLength(1);
    expect(root.querySelector('button[data-variant="primary"]')?.className).toContain('w-full');
    const skip = must(root.querySelector<HTMLElement>('[data-first-run-stepper-skip]'), 'Skip for now');
    expect(skip.textContent).toBe('Skip for now');
    expect(skip.getAttribute('data-variant')).toBe('quiet');
    skip.click();
    expect(skipped).toEqual(['x']);
    await view.unmount();
  });

  it('is ONE line over Home once Setup is done: "Last step: add a project, …", the step’s button plain (not filled), and an x that skips', async () => {
    const ran: string[] = [];
    const skipped: string[] = [];
    const view = await mount(
      <StepperView
        action={{ label: 'Name this machine', run: () => ran.push('go') }}
        onDismiss={() => undefined}
        onSkip={() => skipped.push('x')}
        steps={lineSteps(deriveSteps({ ...ALL, passkey: false, name: false }))}
      />,
    );
    const root = view.container;
    expect(root.querySelector('[data-form="line"]')).not.toBeNull();
    expect(root.querySelector('h2')).toBeNull();
    expect(root.querySelector('p')?.textContent).toBe(
      'Last step: name this computer, so you can tell it apart on your devices',
    );
    expect(root.querySelector('section')?.className).toContain('flex-nowrap');
    expect(root.querySelector('p')?.className).toContain('truncate');
    expect(root.textContent).not.toContain('passkey');
    expect(root.querySelectorAll('button[data-variant="primary"]')).toHaveLength(0);
    must(root.querySelector<HTMLElement>('[data-first-run-stepper-action="name"]'), 'the button').click();
    must(root.querySelector<HTMLElement>('[data-first-run-stepper-skip]'), 'the x').click();
    expect(ran).toEqual(['go']);
    expect(skipped).toEqual(['x']);
    await view.unmount();
  });

  it('counts the steps left in the line, and a locked step keeps its Unlock', async () => {
    const view = await mount(
      <StepperView
        action={{ label: 'Unlock', run: () => undefined }}
        onDismiss={() => undefined}
        steps={lineSteps(deriveSteps({ ...ALL, name: false, project: false }))}
      />,
    );
    expect(view.container.querySelector('p')?.textContent).toContain('2 steps left: name this computer');
    expect(view.container.querySelector('[data-first-run-stepper-action="name"]')?.textContent).toBe('Unlock');
    await view.unmount();
  });

  it('draws done / current / next with exactly one highlight and one button', async () => {
    const ran: string[] = [];
    const view = await mount(
      <StepperView
        action={{ label: 'Continue setup', run: () => ran.push('go') }}
        onDismiss={() => undefined}
        steps={deriveSteps({ ...ALL, setup: false, project: false })}
      />,
    );
    const items = [...view.container.querySelectorAll('[data-step]')].map(
      item => `${item.getAttribute('data-step')}:${item.getAttribute('data-state')}`,
    );
    expect(items).toEqual(['pair:done', 'passkey:done', 'name:done', 'setup:current', 'project:next']);
    expect(view.container.textContent).toContain('Paired');
    expect(view.container.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
    const buttons = view.container.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe('Continue setup');
    must(buttons[0], 'the action').click();
    expect(ran).toEqual(['go']);
    // State is said in words too, not only in marks.
    expect(view.container.textContent).toContain('Setup — up next');
    expect(view.container.textContent).toContain('Project — later');
    await view.unmount();
  });

  it('the Project step, on the line, offers Create a project, Continue a conversation as a quiet button beside it, and the projectless words as the tooltip', async () => {
    const ran: string[] = [];
    const view = await mount(
      <StepperView
        action={{
          label: 'Create a project',
          run: () => ran.push('create'),
          alternative: { label: 'Continue a conversation', run: () => ran.push('resume') },
          note: 'Without a project, a ferret works in a folder you name.',
        }}
        onDismiss={() => undefined}
        steps={deriveSteps({ ...ALL, project: false })}
      />,
    );
    expect(view.container.querySelector('[data-form="line"]')).not.toBeNull();
    const primary = must(
      view.container.querySelector<HTMLElement>('[data-first-run-stepper-action="project"]'),
      'primary',
    );
    const other = must(
      view.container.querySelector<HTMLElement>('[data-first-run-stepper-alternative="project"]'),
      'alternative',
    );
    expect(primary.textContent).toBe('Create a project');
    expect(other.textContent).toBe('Continue a conversation');
    expect(view.container.querySelectorAll('button[data-variant="primary"]')).toHaveLength(0);
    expect(view.container.querySelector('p')?.getAttribute('title')).toContain('works in a folder you name');
    // A phone has no tooltip: the second way is described by the same words.
    const describedBy = other.getAttribute('aria-describedby') ?? '';
    expect(view.container.querySelector(`[id="${describedBy}"]`)?.textContent).toContain('works in a folder you name');
    primary.click();
    other.click();
    expect(ran).toEqual(['create', 'resume']);
    await view.unmount();
  });

  it('says no projectless words once the step is done (a finished stepper explains nothing)', async () => {
    const view = await mount(
      <StepperView
        action={{ label: 'x', run: () => undefined, note: 'gone' }}
        onDismiss={() => undefined}
        steps={deriveSteps(ALL)}
      />,
    );
    expect(view.container.querySelector('p[title]')).toBeNull();
    expect(view.container.textContent).toContain('This computer is set up');
    await view.unmount();
  });

  it('offers Dismiss only once every step is done', async () => {
    const open = await mount(
      <StepperView onDismiss={() => undefined} steps={deriveSteps({ ...ALL, project: false })} />,
    );
    expect(open.container.querySelector('[data-first-run-stepper-dismiss]')).toBeNull();
    await open.unmount();
    const dismissed: string[] = [];
    const done = await mount(<StepperView onDismiss={() => dismissed.push('x')} steps={deriveSteps(ALL)} />);
    must(done.container.querySelector<HTMLElement>('[data-first-run-stepper-dismiss]'), 'dismiss').click();
    expect(dismissed).toEqual(['x']);
    await done.unmount();
  });
});

describe('Skip for now: setup holds the machine page until it is done or skipped', () => {
  it('offers Skip for now while a step is open, and not once every step is done', async () => {
    const skipped: string[] = [];
    const open = await mount(
      <StepperView
        onDismiss={() => undefined}
        onSkip={() => skipped.push('x')}
        steps={deriveSteps({ ...ALL, project: false })}
      />,
    );
    must(open.container.querySelector<HTMLElement>('[data-first-run-stepper-skip]'), 'skip').click();
    expect(skipped).toEqual(['x']);
    await open.unmount();
    const done = await mount(
      <StepperView onDismiss={() => undefined} onSkip={() => undefined} steps={deriveSteps(ALL)} />,
    );
    expect(done.container.querySelector('[data-first-run-stepper-skip]')).toBeNull();
    await done.unmount();
  });

  it('while a step is open the rail holds the page; skipping puts it away, and it stays away after a reload', async () => {
    const harness = StepperHarness.answering({ setup: false });
    const view = await mount(<harness.WithSkip />);
    await harness.settle();
    expect(view.container.querySelector('[data-holding]')?.getAttribute('data-holding')).toBe('true');
    expect(view.container.querySelector('[data-first-run-stepper="open"]')).not.toBeNull();
    await act(async () => view.container.querySelector<HTMLElement>('[data-first-run-stepper-skip]')?.click());
    await harness.settle();
    expect(view.container.querySelector('[data-holding]')?.getAttribute('data-holding')).toBe('false');
    expect(view.container.querySelector('[data-first-run-stepper]')).toBeNull();
    await view.unmount();

    // A reload: the step is still open on the machine, but the person skipped it, so the page is theirs.
    const reloaded = StepperHarness.answering({ setup: false }, harness.storage);
    const again = await mount(<reloaded.WithSkip />);
    await reloaded.settle();
    expect(again.container.querySelector('[data-first-run-stepper]')).toBeNull();
    expect(again.container.querySelector('[data-holding]')?.getAttribute('data-holding')).toBe('false');
    await again.unmount();
  });

  it('a machine that is already set up holds nothing', async () => {
    const harness = StepperHarness.answering({});
    const view = await mount(<harness.WithSkip />);
    await harness.settle();
    expect(view.container.querySelector('[data-holding]')?.getAttribute('data-holding')).toBe('false');
    await view.unmount();
  });
});

describe('the stepper on a machine', () => {
  it('draws nothing until it knows, then draws the steps once', async () => {
    const blank = StepperHarness.silent(StepperHarness.answering({}).storage);
    const waiting = await mount(<blank.Component />);
    expect(waiting.container.querySelector('[data-first-run-stepper]')).toBeNull();
    await waiting.unmount();
    const harness = StepperHarness.answering({ project: false });
    const view = await mount(<harness.Component />);
    await harness.settle();
    expect(view.container.querySelectorAll('[data-first-run-stepper="open"]')).toHaveLength(1);
    await view.unmount();
  });

  it('resumes after a reload: the remembered steps draw at once, before any read comes back', async () => {
    const first = StepperHarness.answering({ setup: false });
    const before = await mount(<first.Component />);
    await first.settle();
    expect(before.container.querySelector('[data-state="current"]')?.getAttribute('data-step')).toBe('setup');
    await before.unmount();

    // A reload: new page, same storage, a machine that has not answered yet.
    const reloaded = StepperHarness.silent(first.storage);
    const after = await mount(<reloaded.Component />);
    expect(after.container.querySelector('[data-state="current"]')?.getAttribute('data-step')).toBe('setup');
    await after.unmount();
  });

  it('an already set-up machine shows NOTHING: no stepper, no completion card, even on fresh storage', async () => {
    const harness = StepperHarness.answering({});
    const view = await mount(<harness.Component />);
    await harness.settle();
    expect(view.container.querySelector('[data-first-run-stepper]')).toBeNull();
    await view.unmount();
  });

  it('a machine whose every ferret is archived is not waiting for a project (it works projectless)', async () => {
    const harness = StepperHarness.answering({ conversation: true, archivedFerret: true });
    const view = await mount(<harness.Component />);
    await harness.settle();
    expect(view.container.querySelector('[data-first-run-stepper]')).toBeNull();
    await view.unmount();
  });

  it('a dismissed stepper stays away after a reload, until a step opens again', async () => {
    // The stepper was open on this device (a project to make), then the last step was done: the card says so.
    const done = StepperHarness.answering({ project: false });
    const view = await mount(<done.Component />);
    await done.settle();
    expect(view.container.querySelector('[data-first-run-stepper="open"]')).not.toBeNull();
    done.change({});
    await done.settle();
    expect(view.container.querySelector('[data-first-run-stepper="done"]')).not.toBeNull();
    await done.dismiss(view.container);
    expect(view.container.querySelector('[data-first-run-stepper]')).toBeNull();
    await view.unmount();

    const reloaded = StepperHarness.answering({}, done.storage);
    const again = await mount(<reloaded.Component />);
    await reloaded.settle();
    expect(again.container.querySelector('[data-first-run-stepper]')).toBeNull();
    await again.unmount();

    // A project is gone: a step is open again, so the stepper has something to say. A finished machine is not asked on opening
    // (see stepper-quiet.test.tsx): the machine says so with its own `OnboardingChanged`, which always starts a batch.
    const reopened = StepperHarness.answering({}, done.storage);
    const last = await mount(<reopened.Component />);
    await reopened.settle();
    reopened.change({ project: false });
    await reopened.settle();
    expect(last.container.querySelector('[data-first-run-stepper="open"]')).not.toBeNull();
    await last.unmount();
  });

  it('asks the machine six quiet reads on open (the archive too, as no project and no live ferret answers) and none by itself afterwards (no polling)', async () => {
    const harness = StepperHarness.answering({ project: false });
    const view = await mount(<harness.Component />);
    await harness.settle();
    expect(harness.calls()).toBe(6);
    for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setImmediate(resolve));
    expect(harness.calls()).toBe(6);
    await view.unmount();
  });

  it('re-reads when the machine says a step changed', async () => {
    const harness = StepperHarness.answering({ project: false });
    const view = await mount(<harness.Component />);
    await harness.settle();
    harness.change({ project: true });
    await harness.settle();
    expect(view.container.querySelector('[data-first-run-stepper="done"]')).not.toBeNull();
    await view.unmount();
  });
});

describe('the stepper through a lock and a slow read', () => {
  it('an already set-up machine that was LOCKED shows the Unlock card, and after the unlock shows NOTHING (no false "set up" card)', async () => {
    const harness = StepperHarness.answering({});
    const view = await mount(<harness.Component locked />);
    await harness.settle();
    expect(view.container.querySelector('[data-first-run-stepper="open"]')).not.toBeNull();
    await view.render(<harness.Component locked={false} />);
    await harness.settle();
    expect(view.container.querySelector('[data-first-run-stepper]')).toBeNull();
    await view.unmount();
    // ...and after a reload on the same storage too.
    const again = StepperHarness.answering({}, harness.storage);
    const reloaded = await mount(<again.Component />);
    await again.settle();
    expect(reloaded.container.querySelector('[data-first-run-stepper]')).toBeNull();
    await reloaded.unmount();
  });

  it('with no passkey and no setup step done, a slow passkey read draws nothing, then Passkey as the current step (never Setup first)', async () => {
    const harness = StepperHarness.answering({ passkey: false, setup: false }).holdPasskey();
    const view = await mount(<harness.Component />);
    await harness.settle(); // every other read has answered; the passkey one has not
    expect(view.container.querySelector('[data-first-run-stepper]')).toBeNull();
    harness.releasePasskey();
    await harness.settle();
    const current = [...view.container.querySelectorAll('[data-state="current"]')].map(item =>
      item.getAttribute('data-step'),
    );
    expect(current).toEqual(['passkey']);
    await view.unmount();
  });

  it('a slow passkey read behind remembered steps keeps the remembered current step, not a different one', async () => {
    const first = StepperHarness.answering({ passkey: false, setup: false });
    const before = await mount(<first.Component />);
    await first.settle();
    await before.unmount();
    const reloaded = StepperHarness.answering({ passkey: false, setup: false }, first.storage).holdPasskey();
    const after = await mount(<reloaded.Component />);
    await reloaded.settle();
    expect(after.container.querySelector('[data-state="current"]')?.getAttribute('data-step')).toBe('passkey');
    await after.unmount();
  });

  it('on a phone the line is short: "Last step: a project", the button "Create", and no second way', async () => {
    const width = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      const view = await mount(
        <StepperView
          action={{
            label: 'Create a project',
            run: () => undefined,
            alternative: { label: 'Continue a conversation', run: () => undefined },
            note: 'Without a project, a ferret works in a folder you name.',
          }}
          onDismiss={() => undefined}
          onSkip={() => undefined}
          steps={lineSteps(deriveSteps({ ...ALL, passkey: false, project: false }))}
        />,
      );
      const root = view.container;
      expect(root.querySelector('p')?.textContent).toBe('Last step: a project');
      expect(root.querySelector('[data-first-run-stepper-action="project"]')?.textContent).toBe('Create');
      expect(root.querySelector('[data-first-run-stepper-alternative]')).toBeNull();
      expect(root.querySelector('[data-first-run-stepper-skip]')?.className).toContain('min-h-[44px]');
      await view.unmount();
    } finally {
      if (width !== undefined) Object.defineProperty(window, 'innerWidth', width);
    }
  });
});
