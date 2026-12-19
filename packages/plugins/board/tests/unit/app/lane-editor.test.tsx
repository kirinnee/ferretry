import { afterEach, describe, expect, it } from 'bun:test';
import type { ReactElement } from 'react';
import {
  type BoardProject,
  boardErr,
  boardOk,
  LANE_TEMPLATES,
  type Lane,
  type LaneSet,
} from '../../../contract/index.ts';
import type { BoardActions } from '../../../app/lib/board-actions.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { LaneEditor, LaneEditorPage } from '../../../app/views/lane-editor.tsx';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { choose, labelOf, openBox, optionsOpen, shownBy } from '../../support/select-box.ts';
import { fakeEnvironment, fakePort, laneSetFor, laptop, PROJECT } from './board-support.ts';

type Actions = Pick<BoardActions, 'acceptLanes' | 'saveLanes' | 'adoptTemplate'>;

interface Recorded extends Actions {
  readonly calls: unknown[];
}

const recorder = (fail?: { code: string | null; message: string }): Recorded => {
  const calls: unknown[] = [];
  const answer = async (call: unknown) => {
    calls.push(call);
    return fail === undefined ? boardOk(laneSetFor()) : boardErr({ status: 409, ...fail });
  };
  return {
    calls,
    adoptTemplate: (_daemon, projectId, template) => answer({ adopt: template, projectId }),
    saveLanes: (_daemon, projectId, edit) => answer({ save: edit, projectId }),
    acceptLanes: (_daemon, projectId, version) => answer({ accept: version, projectId }),
  };
};

const proposed = (): LaneSet => ({ ...laneSetFor(), confirmedBy: null, proposedBy: 'mvuc7tsf-0c3d50df' });

const projectOf = (laneSet: LaneSet | null): BoardProject => ({
  id: PROJECT,
  name: 'ferretry',
  path: '/work/ferretry',
  laneSet,
});

let open: Mounted | null = null;
afterEach(async () => {
  await open?.unmount();
  open = null;
  window.history.replaceState({}, '', '/');
});

const show = async (element: ReactElement): Promise<Mounted> => {
  open = await mount(element);
  return open;
};

const names = ferretNamer(new Map([['mvuc7tsf-0c3d50df', 'denisha']]));

const editor = (laneSet: LaneSet | null, actions: Actions = recorder(), onReload = () => undefined) => (
  <LaneEditor
    actions={actions}
    daemonId={laptop.daemonId}
    names={names}
    onReload={onReload}
    project={projectOf(laneSet)}
  />
);

const click = async (element: Element): Promise<void> => {
  await interact(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

ensureDom();
const nativeInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

const type = async (input: Element, text: string): Promise<void> => {
  await interact(() => {
    nativeInput?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const byLabel = (view: Mounted, label: string): HTMLElement =>
  must(view.container.querySelector<HTMLElement>(`[aria-label="${label}"]`), label);

const buttonSaying = (view: Mounted, text: string): HTMLButtonElement =>
  must(
    [...view.container.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === text),
    `the “${text}” button`,
  );

const stageButton = (view: Mounted, laneName: string, kind: 'gate' | 'auto'): HTMLInputElement =>
  must(
    byLabel(view, `Stage of ${laneName}`).querySelector<HTMLInputElement>(`[data-stage="${kind}"]`),
    `the ${kind} stage of ${laneName}`,
  );

const gatePanel = (view: Mounted, laneId: string): HTMLElement =>
  must(view.container.querySelector<HTMLElement>(`[data-lane-gate="${laneId}"]`), `the gate of ${laneId}`);

const savedLane = (actions: Recorded, id: string) => {
  const call = actions.calls[0] as { save: { layout: { lanes: Lane[] } } };
  return must(
    call.save.layout.lanes.find(lane => lane.id === id),
    `the saved ${id} lane`,
  );
};

const problems = (view: Mounted): string => view.container.querySelector('[data-lane-problems]')?.textContent ?? '';

describe('the template picker', () => {
  it('previews all six templates as chips for a project with no lanes', async () => {
    // Act
    const view = await show(editor(null));

    // Assert
    const items = [...view.container.querySelectorAll('[data-lane-template]')];
    expect(items.map(item => item.getAttribute('data-lane-template'))).toEqual(Object.keys(LANE_TEMPLATES));
    expect(items).toHaveLength(6);
    const quick = must(view.container.querySelector('[data-lane-template="quick"]'), 'the quick template');
    expect([...quick.querySelectorAll('li')].map(chip => chip.textContent)).toEqual(
      LANE_TEMPLATES.quick.lanes.map(lane => lane.name),
    );
  });

  it('adopts the picked template for this project', async () => {
    // Arrange
    const actions = recorder();
    const view = await show(editor(null, actions));

    // Act
    await click(buttonSaying(view, 'Use Quick'));

    // Assert
    expect(actions.calls).toEqual([{ adopt: 'quick', projectId: PROJECT }]);
    expect(view.container.querySelector('[data-lane-failure]')).toBeNull();
  });

  it('says why a template could not be adopted', async () => {
    // Arrange
    const actions = recorder({ code: 'owner-only', message: 'no' });
    const view = await show(editor(null, actions));

    // Act
    await click(buttonSaying(view, 'Use Quick'));

    // Assert
    expect(view.container.querySelector('[data-lane-failure]')?.textContent).toBe(
      'Only the owner can change confirmed lanes.',
    );
  });
});

describe('editing the lanes', () => {
  it('starts clean: nothing to save or discard, and no problems', async () => {
    // Act
    const view = await show(editor(laneSetFor()));

    // Assert
    expect(buttonSaying(view, 'Save lanes').disabled).toBe(true);
    expect(buttonSaying(view, 'Discard changes').disabled).toBe(true);
    expect(view.container.querySelector('[data-lane-problems]')).toBeNull();
    expect(view.container.querySelector('[data-lane-banner]')).toBeNull();
    expect(view.container.textContent).toContain('Version 1 · confirmed');
  });

  it('renames a lane without changing its id and saves the edit against the version it saw', async () => {
    // Arrange
    const actions = recorder();
    const view = await show(editor(laneSetFor(), actions));

    // Act
    await type(byLabel(view, 'Name of lane implement'), 'Build');
    await click(buttonSaying(view, 'Save lanes'));

    // Assert
    const call = actions.calls[0] as { save: { version: number; layout: { lanes: { id: string; name: string }[] } } };
    expect(call.save.version).toBe(1);
    expect(call.save.layout.lanes.find(lane => lane.id === 'implement')?.name).toBe('Build');
  });

  it('B5-24 shows Save lanes as working while the machine answers, and a second press saves once', async () => {
    // Arrange
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    const actions = recorder();
    const held: Recorded = {
      ...actions,
      saveLanes: async (...args) => {
        await gate;
        return actions.saveLanes(...args);
      },
    };
    const view = await show(editor(laneSetFor(), held));
    await type(byLabel(view, 'Name of lane implement'), 'Build');

    // Act
    const save = buttonSaying(view, 'Save lanes');
    await click(save);

    // Assert
    expect(save.getAttribute('aria-busy')).toBe('true');
    expect(save.disabled).toBe(true);
    expect(save.textContent).toBe('Saving…');
    await click(save);
    await interact(async () => {
      release();
      await gate;
    });
    expect(actions.calls).toHaveLength(1);
    expect(buttonSaying(view, 'Save lanes').getAttribute('aria-busy')).toBeNull();
  });

  it('changes the category, the triggers, the owner gate and the stale time of a lane', async () => {
    // Arrange
    const actions = recorder();
    const view = await show(editor(laneSetFor(), actions));
    const row = must(view.container.querySelector('[data-lane-row="implement"]'), 'the implement row');

    // Act
    await choose(byLabel(view, 'Category of Implement'), 'In review');
    const triggers = must(row.querySelector('[data-lane-triggers]'), 'the trigger list');
    const trigger = [...triggers.querySelectorAll('button')].find(node => node.textContent === 'a PR opens');
    await click(must(trigger, 'the PR opens trigger'));
    const already = [...triggers.querySelectorAll('button')].find(node => node.textContent === 'work starts');
    await click(must(already, 'the work starts trigger'));
    await click(stageButton(view, 'Implement', 'gate'));
    await type(byLabel(view, 'Stale after for Implement'), '6h');
    await click(buttonSaying(view, 'Save lanes'));

    // Assert
    const call = actions.calls[0] as {
      save: {
        layout: {
          lanes: {
            id: string;
            category: string;
            enterOn?: string[];
            ownerGate?: boolean;
            staleAfter?: string;
            stage?: { kind: string };
          }[];
        };
      };
    };
    const saved = must(
      call.save.layout.lanes.find(lane => lane.id === 'implement'),
      'the saved lane',
    );
    expect(saved.category).toBe('review');
    expect(saved.enterOn).toEqual(['pr.opened']);
    expect(saved.ownerGate).toBe(true);
    expect(saved.stage?.kind).toBe('gate');
    expect(saved.staleAfter).toBe('6h');
  });

  it('shows what a lane is entered on, or that it is manual only', async () => {
    // Act
    const view = await show(editor(laneSetFor()));

    // Assert
    const summary = (id: string) => view.container.querySelector(`[data-lane-triggers="${id}"] summary`)?.textContent;
    expect(summary('implement')).toBe('Moves a task in when: work starts');
    expect(summary('todo')).toBe('Moves a task in when: nothing (you move it by hand)');
    expect(summary('review')).toBe('Moves a task in when: a PR opens, a PR is ready, the ferret says done');
  });

  it('names categories and the owner gate in plain words', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));

    // Act
    await openBox(byLabel(view, 'Category of Implement'));
    const options = optionsOpen().map(labelOf);
    const closedGate = must(
      view.container.querySelector('[data-lane-row="closed"] label[title]'),
      'the closed lane gate label',
    );

    // Assert
    expect(options).toEqual(['Backlog', 'Active', 'In review', 'Shipped', 'To test (verify)', 'Closed']);
    expect(view.container.querySelector('[data-lane-row="implement"] input[type="checkbox"]')).toBeNull();
    expect(closedGate.getAttribute('title')).toBe('The owner must move tasks into this lane.');
    expect(view.container.textContent).toContain('Stale after');
  });

  it('draws the delete buttons neutral until they are hovered', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));

    // Act
    const button = byLabel(view, 'Delete Implement');

    // Assert
    expect(button.getAttribute('data-variant')).toBeNull();
    expect(button.className).toContain('hover:text-err');
  });

  it('reorders lanes and stops at both ends', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));
    const order = () =>
      [...view.container.querySelectorAll('[data-lane-row]')].map(row => row.getAttribute('data-lane-row'));
    const before = order();

    // Act
    await click(byLabel(view, 'Move Implement up'));

    // Assert
    expect((byLabel(view, 'Move Todo up') as HTMLButtonElement).disabled).toBe(true);
    const lanes = LANE_TEMPLATES['pr-release-verify'].lanes;
    const last = lanes[lanes.length - 1]?.name ?? '';
    expect((byLabel(view, `Move ${last} down`) as HTMLButtonElement).disabled).toBe(true);
    const after = order();
    expect(after).not.toEqual(before);
    expect(after.indexOf('implement')).toBe(before.indexOf('implement') - 1);
  });

  it('adds a lane with a fresh id and stops at the lane limit', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));
    const count = () => view.container.querySelectorAll('[data-lane-row]').length;
    const start = count();

    // Act
    await click(buttonSaying(view, 'Add lane'));

    // Assert
    expect(count()).toBe(start + 1);
    for (let index = count(); index < 16; index += 1) await click(buttonSaying(view, 'Add lane'));
    expect(count()).toBe(16);
    expect(buttonSaying(view, 'Add lane').disabled).toBe(true);
    const ids = [...view.container.querySelectorAll('[data-lane-row]')].map(row => row.getAttribute('data-lane-row'));
    expect(new Set(ids).size).toBe(16);
  });

  it('discards the draft back to the saved lanes', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));
    await type(byLabel(view, 'Name of lane implement'), 'Build');

    // Act
    await click(buttonSaying(view, 'Discard changes'));

    // Assert
    expect((byLabel(view, 'Name of lane implement') as HTMLInputElement).value).toBe('Implement');
    expect(buttonSaying(view, 'Save lanes').disabled).toBe(true);
  });

  it('shows a workflow that skips a lane differently from one that walks it', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));

    // Act
    const skipped = byLabel(view, 'quick walks Plan/Design');
    const walked = byLabel(view, 'quick walks Review/CI');

    // Assert
    expect(skipped.getAttribute('aria-pressed')).toBe('false');
    expect(skipped.className).not.toContain('line-through');
    expect(walked.className).not.toContain('line-through');
    expect(skipped.querySelector('svg')).toBeNull();
    expect(walked.querySelector('svg')).not.toBeNull();
    expect(byLabel(view, 'design-first walks Plan/Design').getAttribute('aria-pressed')).toBe('true');
  });

  it('lets a workflow skip a lane', async () => {
    // Arrange
    const actions = recorder();
    const view = await show(editor(laneSetFor(), actions));
    const chip = byLabel(view, 'quick walks Review/CI');
    expect(chip.getAttribute('aria-pressed')).toBe('true');

    // Act
    await click(chip);
    await click(buttonSaying(view, 'Save lanes'));

    // Assert
    expect(byLabel(view, 'quick walks Review/CI').getAttribute('aria-pressed')).toBe('false');
    const call = actions.calls[0] as { save: { layout: { variants: Record<string, string[]> } } };
    expect(call.save.layout.variants.quick).not.toContain('review');
  });
});

describe('the stage of a lane', () => {
  it('shows each lane as a gate or automatic, and none for the closed lane', async () => {
    // Act
    const view = await show(editor(laneSetFor()));

    // Assert
    const pressed = (name: string, kind: 'gate' | 'auto') => stageButton(view, name, kind).checked;
    expect(pressed('Plan/Design', 'gate')).toBe(true);
    expect(pressed('To test', 'gate')).toBe(true);
    expect(pressed('Implement', 'auto')).toBe(true);
    expect(pressed('Implement', 'gate')).toBe(false);
    expect(stageButton(view, 'Implement', 'gate').closest('label')?.textContent).toBe('Gate');
    expect(stageButton(view, 'Implement', 'auto').closest('label')?.textContent).toBe('Automatic');
    expect(view.container.querySelector('[aria-label="Stage of Closed"]')).toBeNull();
    expect(view.container.querySelector('[data-lane-row="closed"] input[type="checkbox"]')).not.toBeNull();
  });

  it('lists a gate’s options with their outcomes, and no gate panel for an automatic lane', async () => {
    // Act
    const view = await show(editor(laneSetFor()));

    // Assert
    const tested = gatePanel(view, 'tested');
    const labels = [...tested.querySelectorAll<HTMLInputElement>('input')].map(input => input.value);
    const outcomes = [...tested.querySelectorAll<HTMLElement>('[role="combobox"]')].map(shownBy);
    expect(labels).toEqual(['Done', 'Not good']);
    expect(outcomes).toEqual(['Close', 'Not good (reopen and talk)']);
    expect(view.container.querySelector('[data-lane-gate="implement"]')).toBeNull();
  });

  it('turns an automatic lane into a gate and back, owner-gating it and then freeing it', async () => {
    // Arrange
    const actions = recorder();
    const view = await show(editor(laneSetFor(), actions));

    // Act
    await click(stageButton(view, 'Implement', 'gate'));

    // Assert
    expect(gatePanel(view, 'implement').querySelector('input')?.value).toBe('OK to build');

    // Act
    await click(stageButton(view, 'Implement', 'auto'));

    // Assert
    expect(view.container.querySelector('[data-lane-gate="implement"]')).toBeNull();
    await click(
      buttonSaying(view, 'Save lanes').disabled
        ? stageButton(view, 'Implement', 'auto')
        : buttonSaying(view, 'Save lanes'),
    );
    const saved = savedLane(actions, 'implement');
    expect(saved.stage).toEqual({ kind: 'auto', triggers: ['work.started'] });
    expect(saved.ownerGate).toBeUndefined();
  });

  it('adds, relabels, retargets and removes options, and saves them as the gate', async () => {
    // Arrange
    const actions = recorder();
    const view = await show(editor(laneSetFor(), actions));
    const add = () =>
      must(
        [...gatePanel(view, 'implement').querySelectorAll('button')].find(node =>
          node.textContent?.includes('Add option'),
        ),
        'the Add option button',
      );

    // Act
    await click(stageButton(view, 'Implement', 'gate'));
    await click(add());
    await type(byLabel(view, 'Label of option 2 of Implement'), 'Try again');
    await choose(byLabel(view, 'Outcome of option 2 of Implement'), 'Go to Todo');
    await click(buttonSaying(view, 'Save lanes'));

    // Assert
    expect(savedLane(actions, 'implement').stage).toEqual({
      kind: 'gate',
      options: [
        { id: 'ok', label: 'OK to build', outcome: { kind: 'next' } },
        { id: 'option', label: 'Try again', outcome: { kind: 'lane', laneId: 'todo' } },
      ],
    });

    // Act: the third option is the last, and one can be removed again.
    await click(add());
    expect(add().disabled).toBe(true);
    await click(byLabel(view, 'Remove option 3 of Implement'));
    expect(add().disabled).toBe(false);
    expect(gatePanel(view, 'implement').querySelectorAll('li')).toHaveLength(2);
  });

  it('keeps the last option, and offers Not good (reopen and talk) to one option only', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));

    // Assert: To test already reopens on its second option, so its first cannot.
    expect(byLabel(view, 'Remove option 1 of Plan/Design').hasAttribute('disabled')).toBe(true);
    const reopenDisabled = async (label: string): Promise<boolean> => {
      await openBox(byLabel(view, label));
      const choice = must(
        optionsOpen().find(option => labelOf(option) === 'Not good (reopen and talk)'),
        'the reopen choice',
      );
      const disabled = choice.getAttribute('aria-disabled') === 'true';
      await interact(() => byLabel(view, label).click()); // the trigger toggles it shut
      return disabled;
    };
    await click(stageButton(view, 'Implement', 'gate'));
    await click(
      must(
        [...gatePanel(view, 'implement').querySelectorAll('button')].find(node =>
          node.textContent?.includes('Add option'),
        ),
        'the Add option button',
      ),
    );
    expect(await reopenDisabled('Outcome of option 2 of Implement')).toBe(false);
    expect(await reopenDisabled('Outcome of option 1 of To test')).toBe(true);
    expect(await reopenDisabled('Outcome of option 2 of To test')).toBe(false);
    await choose(byLabel(view, 'Outcome of option 2 of Implement'), 'Not good (reopen and talk)');
    expect(await reopenDisabled('Outcome of option 1 of Implement')).toBe(true);
  });

  it('offers the next lane, any other lane, Not good and Close, and never the gate’s own lane', async () => {
    // Act
    const view = await show(editor(laneSetFor()));

    // Assert
    await openBox(byLabel(view, 'Outcome of option 1 of Plan/Design'));
    const choices = optionsOpen().map(labelOf);
    expect(choices[0]).toBe('Next lane');
    expect(choices.at(-2)).toBe('Not good (reopen and talk)');
    expect(choices.at(-1)).toBe('Close');
    expect(choices).toContain('Go to Implement');
    expect(choices).not.toContain('Go to Plan/Design');
  });

  it('names a blank option label and blocks saving until it is fixed', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));

    // Act
    await type(byLabel(view, 'Label of option 1 of To test'), '  ');

    // Assert
    expect(problems(view)).toContain('An option needs a label.');
    expect(byLabel(view, 'Label of option 1 of To test').getAttribute('aria-invalid')).toBe('true');
    expect(buttonSaying(view, 'Save lanes').disabled).toBe(true);
  });

  it('draws trigger chips for a lane and marks the reported ones', async () => {
    // Act
    const view = await show(editor(laneSetFor()));

    // Assert
    const chips = [
      ...must(view.container.querySelector('[data-lane-triggers="implement"]'), 'triggers').querySelectorAll('button'),
    ];
    expect(chips).toHaveLength(10);
    const reported = chips.filter(chip => chip.textContent?.includes('reported with fy task trigger'));
    expect(reported.map(chip => chip.textContent?.split(' · ')[0])).toEqual([
      'a reviewer approves the PR',
      'a deploy is reported done',
    ]);
  });

  it('draws unselected trigger chips as plain outlines and selected ones tinted with a tick', async () => {
    const view = await show(editor(laneSetFor()));
    const chips = [
      ...must(view.container.querySelector('[data-lane-triggers="implement"]'), 'triggers').querySelectorAll('button'),
    ];
    const on = chips.filter(chip => chip.getAttribute('aria-pressed') === 'true');
    const off = chips.filter(chip => chip.getAttribute('aria-pressed') === 'false');
    expect(on.length).toBeGreaterThan(0);
    expect(off.length).toBeGreaterThan(0);
    for (const chip of on) expect(chip.querySelector('svg')).not.toBeNull();
    for (const chip of off) expect(chip.querySelector('svg')).toBeNull();
    expect(view.container.innerHTML).not.toContain('line-through');
  });

  it('keeps each gate option, its answer and its outcome, in one group with the remove control', async () => {
    const view = await show(editor(laneSetFor()));
    const group = must(view.container.querySelector('[data-lane-gate="tested"] [data-gate-option]'), 'an option');
    expect(group.querySelector('input[aria-label^="Label of option 1"]')).not.toBeNull();
    expect(group.querySelector('[role="combobox"][aria-label^="Outcome of option 1"]')).not.toBeNull();
    expect(group.querySelector('button[aria-label^="Remove option 1"]')).not.toBeNull();
    expect(group.textContent).toContain('→');
  });

  it('keeps an automatic lane’s stage in step with the triggers chosen', async () => {
    // Arrange
    const actions = recorder();
    const view = await show(editor(laneSetFor(), actions));
    await click(stageButton(view, 'Implement', 'gate'));
    await click(stageButton(view, 'Implement', 'auto'));

    // Act
    const triggers = must(view.container.querySelector('[data-lane-triggers="implement"]'), 'triggers');
    await click(
      must(
        [...triggers.querySelectorAll('button')].find(node => node.textContent === 'a PR opens'),
        'a PR opens',
      ),
    );
    await click(buttonSaying(view, 'Save lanes'));

    // Assert
    expect(savedLane(actions, 'implement').stage).toEqual({ kind: 'auto', triggers: ['work.started', 'pr.opened'] });
  });
});

describe('live validation', () => {
  it('names a problem as it appears and blocks saving until it is fixed', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));

    // Act
    await type(byLabel(view, 'Name of lane implement'), '');

    // Assert
    expect(problems(view).length).toBeGreaterThan(0);
    expect(buttonSaying(view, 'Save lanes').disabled).toBe(true);
    expect(byLabel(view, 'Name of lane implement').getAttribute('aria-invalid')).toBe('true');

    await type(byLabel(view, 'Name of lane implement'), 'Build');
    expect(view.container.querySelector('[data-lane-problems]')).toBeNull();
    expect(buttonSaying(view, 'Save lanes').disabled).toBe(false);
  });

  it('refuses a stale-after that is not a duration', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));

    // Act
    await type(byLabel(view, 'Stale after for Implement'), 'soon');

    // Assert
    expect(problems(view).length).toBeGreaterThan(0);
    expect(byLabel(view, 'Stale after for Implement').getAttribute('aria-invalid')).toBe('true');
    expect(buttonSaying(view, 'Save lanes').disabled).toBe(true);
  });
});

describe('deleting a lane', () => {
  it('needs a lane for its cards before it will delete', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));

    // Act
    await click(byLabel(view, 'Delete Implement'));

    // Assert
    const prompt = must(view.container.querySelector('[data-lane-delete="implement"]'), 'the delete prompt');
    const confirm = must(
      [...prompt.querySelectorAll('button')].find(node => node.textContent === 'Delete lane'),
      'the delete button',
    );
    expect(confirm.disabled).toBe(true);
    expect(shownBy(byLabel(view, 'Where its tasks go'))).toBe('Choose a lane…');
    await openBox(byLabel(view, 'Where its tasks go'));
    const targets = optionsOpen().map(labelOf);
    expect(targets).not.toContain('Implement');
    expect(targets).toContain('Review/CI');

    await choose(byLabel(view, 'Where its tasks go'), 'Review/CI');
    expect(confirm.disabled).toBe(false);
  });

  it('removes the lane, sends where its cards go, and closes the prompt', async () => {
    // Arrange
    const actions = recorder();
    const view = await show(editor(laneSetFor(), actions));
    await click(byLabel(view, 'Delete Implement'));
    await choose(byLabel(view, 'Where its tasks go'), 'Review/CI');

    // Act
    await click(buttonSaying(view, 'Delete lane'));
    await click(buttonSaying(view, 'Save lanes'));

    // Assert
    expect(view.container.querySelector('[data-lane-delete]')).toBeNull();
    expect(view.container.querySelector('[data-lane-row="implement"]')).toBeNull();
    const call = actions.calls[0] as { save: { relocate: Record<string, string> } };
    expect(call.save.relocate).toEqual({ implement: 'review' });
  });

  it('keeps the lane when the prompt is cancelled', async () => {
    // Arrange
    const view = await show(editor(laneSetFor()));
    await click(byLabel(view, 'Delete Implement'));

    // Act
    await click(buttonSaying(view, 'Cancel'));

    // Assert
    expect(view.container.querySelector('[data-lane-delete]')).toBeNull();
    expect(view.container.querySelector('[data-lane-row="implement"]')).not.toBeNull();
  });

  it('does not offer to delete the only lane', async () => {
    // Arrange
    const only = { ...laneSetFor(), lanes: [laneSetFor().lanes[0] as LaneSet['lanes'][number]], variants: {} };

    // Act
    const view = await show(editor(only));

    // Assert
    expect((byLabel(view, `Delete ${only.lanes[0]?.name}`) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('an unconfirmed set', () => {
  it('says who proposed it and accepts it as it stands', async () => {
    // Arrange
    const actions = recorder();
    const view = await show(editor(proposed(), actions));

    // Act
    const banner = must(view.container.querySelector('[data-lane-banner="unconfirmed"]'), 'the banner');
    await click(must(banner.querySelector('button'), 'Accept'));

    // Assert
    expect(banner.textContent).toContain('Proposed by Denisha · not confirmed yet');
    expect(actions.calls).toEqual([{ accept: 1, projectId: PROJECT }]);
    expect(view.container.textContent).toContain('Version 1 · proposed');
  });

  it('will not accept while there are unsaved edits', async () => {
    // Arrange
    const view = await show(editor(proposed()));

    // Act
    await type(byLabel(view, 'Name of lane implement'), 'Build');

    // Assert
    expect(buttonSaying(view, 'Accept').disabled).toBe(true);
  });
});

describe('a ferret’s change waiting for the owner', () => {
  const waiting = (): LaneSet => {
    const live = laneSetFor();
    return {
      ...live,
      pending: {
        version: live.version + 1,
        baseVersion: live.version,
        proposedBy: 'mvuc7tsf-0c3d50df',
        lanes: live.lanes.map(lane => (lane.id === 'implement' ? { ...lane, name: 'Build' } : lane)),
        variants: live.variants,
        doneLane: live.doneLane,
        notGoodLane: live.notGoodLane,
        relocate: {},
      },
    };
  };

  it('says who proposed it, that the board keeps its lanes, and accepts the proposal by its own version', async () => {
    // Arrange
    const actions = recorder();
    const view = await show(editor(waiting(), actions));

    // Act
    const banner = must(view.container.querySelector('[data-lane-banner="pending"]'), 'the banner');
    await click(must(banner.querySelector('button'), 'Accept'));

    // Assert
    expect(banner.textContent).toContain('Proposed by Denisha, waiting for you');
    expect(banner.textContent).toContain('Build');
    expect(banner.textContent).toContain('the board keeps the lanes below until you accept');
    expect(view.container.querySelector('[data-lane-banner="unconfirmed"]')).toBeNull();
    expect(actions.calls).toEqual([{ accept: 2, projectId: PROJECT }]);
  });

  /** The proposal drops the verify lane (a gate) and sends its cards to the closed lane. */
  const risky = (): LaneSet => {
    const live = laneSetFor();
    const verify = must(
      live.lanes.find(lane => lane.category === 'verify'),
      'a verify lane',
    );
    const closed = must(
      live.lanes.find(lane => lane.category === 'closed'),
      'a closed lane',
    );
    const base = waiting();
    return {
      ...base,
      pending: {
        ...(base.pending as NonNullable<LaneSet['pending']>),
        lanes: live.lanes.filter(lane => lane.id !== verify.id),
        variants: {},
        relocate: { [verify.id]: closed.id },
      },
    };
  };

  it('says what accepting would do in the agenda card’s words, and asks again before it does it', async () => {
    // Arrange
    const actions = recorder();
    const set = risky();
    const verify = must(
      laneSetFor().lanes.find(lane => lane.category === 'verify'),
      'a verify lane',
    );
    const view = await show(editor(set, actions));
    const banner = must(view.container.querySelector('[data-lane-banner="pending"]'), 'the banner');

    // Act: the first tap only asks.
    await click(buttonSaying(view, 'Accept'));

    // Assert
    const warnings = must(banner.querySelector('[data-lane-warnings]'), 'the warnings');
    expect(warnings.textContent).toContain(
      `Accepting it removes ${verify.name}, which waits for the owner, and sends its tasks into the closed lane, which closes them`,
    );
    expect(actions.calls).toEqual([]);
    expect(must(banner.querySelector('[data-lane-confirm]'), 'the confirm').textContent).toContain(
      'tasks move and may close',
    );

    // Act: the second tap accepts.
    await click(buttonSaying(view, 'Accept these changes'));

    // Assert
    expect(actions.calls).toEqual([{ accept: 2, projectId: PROJECT }]);
  });

  it('lets the owner back out of the second tap', async () => {
    const actions = recorder();
    const view = await show(editor(risky(), actions));

    await click(buttonSaying(view, 'Accept'));
    await click(buttonSaying(view, 'Cancel'));

    expect(view.container.querySelector('[data-lane-confirm]')).toBeNull();
    expect(buttonSaying(view, 'Accept').textContent).toBe('Accept');
    expect(actions.calls).toEqual([]);
  });

  it('lists no warnings for a change that only renames', async () => {
    const view = await show(editor(waiting()));

    expect(view.container.querySelector('[data-lane-warnings]')).toBeNull();
  });

  it('shows no banner when nothing waits', async () => {
    const view = await show(editor(laneSetFor()));

    expect(view.container.querySelector('[data-lane-banner="pending"]')).toBeNull();
  });
});

describe('a refused write', () => {
  it('says what happened and offers Reload when the lanes moved on', async () => {
    // Arrange
    const actions = recorder({ code: 'version-conflict', message: 'moved' });
    let reloads = 0;
    const view = await show(
      editor(laneSetFor(), actions, () => {
        reloads += 1;
      }),
    );
    await type(byLabel(view, 'Name of lane implement'), 'Build');

    // Act
    await click(buttonSaying(view, 'Save lanes'));

    // Assert
    expect(view.container.querySelector('[data-lane-failure]')?.textContent).toContain('These lanes changed');
    await click(buttonSaying(view, 'Reload'));
    expect(reloads).toBe(1);
    expect(buttonSaying(view, 'Save lanes').disabled).toBe(false);
  });

  it('shows the refusal as the daemon worded it when it has no sentence of its own, and clears it on the next edit', async () => {
    // Arrange
    const actions = recorder({ code: null, message: 'the daemon said no' });
    const view = await show(editor(proposed(), actions));

    // Act
    await click(buttonSaying(view, 'Accept'));

    // Assert
    expect(view.container.querySelector('[data-lane-failure]')?.textContent).toBe('the daemon said no');
    expect(view.container.querySelector('[data-lane-failure] button')).toBeNull();

    await type(byLabel(view, 'Name of lane implement'), 'Build');
    expect(view.container.querySelector('[data-lane-failure]')).toBeNull();
  });
});

describe('S-0128 the lane editor page', () => {
  const backs: string[] = [];
  afterEach(() => {
    backs.length = 0;
  });

  const pageFor = (
    lanes: (() => Promise<readonly BoardProject[]>) | undefined,
    projectId: string,
    port = fakePort({ projects: lanes === undefined ? undefined : async () => await lanes() }),
  ): ReactElement => {
    const store = new DaemonBoardStore(port, fakeEnvironment());
    return (
      <LaneEditorPage
        callsigns={new Map()}
        connection={laptop}
        onBack={() => void backs.push(projectId)}
        projectId={projectId}
        store={store}
      />
    );
  };

  const settle = async (): Promise<void> => {
    await interact(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
  };

  it('shows the project’s editor once its lanes are read', async () => {
    // Act
    const view = await show(pageFor(async () => [projectOf(proposed())], PROJECT));
    await settle();

    // Assert
    expect(view.container.querySelector(`[data-lane-page="${PROJECT}"]`)).not.toBeNull();
    expect(view.container.querySelector('h1')?.textContent).toBe('Lanes · ferretry');
    expect(view.container.querySelector('[data-lane-banner="unconfirmed"]')).not.toBeNull();
  });

  it('offers the template picker for a project with no lanes', async () => {
    // Act
    const view = await show(pageFor(async () => [projectOf(null)], PROJECT));
    await settle();

    // Assert
    expect(view.container.querySelectorAll('[data-lane-template]')).toHaveLength(6);
  });

  it('says so while the lanes are being read', async () => {
    // Act
    const view = await show(pageFor(() => new Promise(() => undefined), PROJECT));

    // Assert
    expect(view.container.textContent).toContain('Loading lanes…');
    expect(view.container.querySelector('[data-loading="page"]')).not.toBeNull();
  });

  it('says so when the read failed', async () => {
    // Act
    const view = await show(
      pageFor(async () => {
        throw new Error('offline');
      }, PROJECT),
    );
    await settle();

    // Assert
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(
      'Could not read this machine’s lanes',
    );
  });

  it('e-retry: a failed read has a Try again button, which reads the lanes again as the person’s press', async () => {
    // Arrange
    let broken = true;
    const presses: (boolean | undefined)[] = [];
    const port = fakePort({
      projects: async (_daemon, press) => {
        presses.push(press?.quiet === false ? false : undefined);
        if (broken) throw new Error('offline');
        return [projectOf(proposed())];
      },
    });
    const view = await show(pageFor(undefined, PROJECT, port));
    await settle();
    expect(view.container.querySelector('[data-lane-read-failed]')).not.toBeNull();
    broken = false;

    // Act
    await click(buttonSaying(view, 'Try again'));
    await settle();

    // Assert
    expect(view.container.querySelector('[data-lane-read-failed]')).toBeNull();
    expect(view.container.querySelector('h1')?.textContent).toBe('Lanes · ferretry');
    // The page's own read (the mount) is unmarked; both the watch and the mount read are the page's, Try again is a press.
    expect(presses.at(-1)).toBe(false);
    expect(presses.slice(0, -1).every(press => press === undefined)).toBe(true);
  });

  it('says so when the machine has no project with that id', async () => {
    // Act
    const view = await show(pageFor(async () => [projectOf(proposed())], '00000000-0000-4000-8000-0000000000ff'));
    await settle();

    // Assert
    expect(view.container.querySelector('[data-lane-page-missing]')).not.toBeNull();
  });

  it('hands Back to the screen that opened it', async () => {
    // Arrange
    const view = await show(pageFor(async () => [projectOf(proposed())], PROJECT));
    await settle();

    // Act
    await click(buttonSaying(view, 'Back'));

    // Assert
    expect(backs).toEqual([PROJECT]);
  });
});
