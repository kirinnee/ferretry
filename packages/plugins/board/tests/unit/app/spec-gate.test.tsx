/**
 * THE SPEC GATE ON THE TOPIC PAGE'S DECISIONS ROW (Work E16, slot `agenda.decision-action`): "Spec version N" and an Approve only when the
 * daemon says the yes is awaited AND this caller's would be taken; the press is the task page's own call; the row hears `onDone` only on a yes;
 * a refusal is the daemon's sentence, handed to the Decisions TAB (`outcome`: the row may be gone by the time it arrives) and the state is read
 * again; every other state draws nothing and gives the agenda's own button back.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, settleUntil, WithViewPlace } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent, Suspense } from 'react';
import { isDecisionActionSlotProps, SPEC_APPROVE } from '../../../contract/index.ts';
import { createSurfaces } from '../../../app/views/surfaces.tsx';
import { boardTask } from './board-support.ts';

ensureDom();

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const SPEC = 'GET /v1/board/tasks/:taskId/spec';
const APPROVE = 'POST /v1/board/tasks/:taskId/spec/approve';

const stateOf = (over: Record<string, unknown> = {}) => ({
  task: { id: 'F1' },
  stage: 'spec',
  version: 2,
  state: 'waiting-owner',
  approver: 'owner',
  canApprove: true,
  reasons: [],
  // The agenda the daemon raised for this version's yes: the row the panel is mounted on in most of these tests.
  agenda: 'A5',
  ...over,
});

const said = {
  task: boardTask('F1'),
  made: [],
  approval: { state: 'approved', approver: 'owner', reasons: [] },
  retriage: [],
};

interface Scene {
  readonly calls: { route: string; init?: { params?: Record<string, string>; body?: unknown } }[];
  readonly claims: (readonly string[])[];
  readonly done: number[];
  /** What the panel told the tab (`outcome`), in order: a sentence, or `null` when a press started or went through. */
  readonly outcomes: { readonly task: string; readonly sentence: string | null }[];
  readonly root: HTMLElement;
}

/** The sentence the tab would be showing now: the last thing the panel told it. */
const shown = (scene: Scene): string | null => scene.outcomes.at(-1)?.sentence ?? null;

const draw = async (
  answers: Record<string, unknown | ((call: { init?: { body?: unknown } }) => unknown)>,
  tasks: readonly string[] = ['F1'],
  agenda = 'A5',
  /** What this device may change on the machine the row is drawn for (a view place of one real paired machine); none given: no place, as in a bare suite. */
  change?: { readonly kind: string; readonly refusal?: string },
): Promise<Scene> => {
  const calls: Scene['calls'] = [];
  const claims: (readonly string[])[] = [];
  const done: number[] = [];
  const outcomes: Scene['outcomes'] = [];
  const client = {
    call: async (route: string, init?: { params?: Record<string, string>; body?: unknown }) => {
      calls.push({ route, ...(init === undefined ? {} : { init }) });
      const answer = answers[route];
      if (answer === undefined) throw Object.assign(new Error('no such route'), { status: 404 });
      return typeof answer === 'function' ? (answer as (call: unknown) => unknown)({ route, init }) : answer;
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const panel = createSurfaces(client).panels['decision-action'] as FunctionComponent<PanelProps>;
  view = await mount(
    createElement(
      WithViewPlace as never,
      {
        place:
          change === undefined
            ? null
            : { daemon: 'fy_daemon_paired_1', machine: 'Durian', authority: () => change, authorityOf: () => change },
      },
      createElement(
        Suspense,
        { fallback: null },
        createElement(panel, {
          subject: agenda,
          agenda,
          topic: 'A1',
          tasks,
          stamp: 's1',
          claim: (ids: readonly string[]) => void claims.push(ids),
          onDone: () => void done.push(done.length),
          outcome: (task: string, sentence: string | null) => void outcomes.push({ task, sentence }),
        } as PanelProps),
      ),
    ),
  );
  const root = view.container as HTMLElement;
  if (tasks.length > 0)
    await settleUntil(
      () => calls.length > 0,
      () => 'no read',
      interact,
    );
  await interact(async () => await new Promise<void>(resolve => setTimeout(resolve, 10)));
  return { calls, claims, done, outcomes, root };
};

const approveButton = (root: HTMLElement): HTMLButtonElement | null =>
  root.querySelector<HTMLButtonElement>('.fy-work-approve button');

describe('the spec gate', () => {
  it('draws one line and no Approve on a LIMITED device (it reads and chats), and keeps Approve for a full one and an unknown one', async () => {
    const limited = await draw({ [SPEC]: stateOf() }, ['F1'], 'A5', { kind: 'refused', refusal: 'device-not-granted' });
    expect(limited.root.querySelector('[data-spec-gate="F1"]')).not.toBeNull();
    expect(approveButton(limited.root)).toBeNull();
    expect(limited.root.querySelector('[data-ask-limited]')?.textContent).toBe(
      'This device can read and chat. Answer on another one, or at the computer.',
    );
    await view?.unmount();
    for (const change of [{ kind: 'open' }, { kind: 'unknown' }] as const) {
      const scene = await draw({ [SPEC]: stateOf() }, ['F1'], 'A5', change);
      expect(approveButton(scene.root)).not.toBeNull();
      expect(scene.root.querySelector('[data-ask-limited]')).toBeNull();
      await view?.unmount();
    }
  });

  it('shows the version and an Approve when the daemon says the owner’s yes is awaited, and claims the agenda’s own approve option', async () => {
    const scene = await draw({ [SPEC]: stateOf() });
    expect(scene.root.querySelector('[data-spec-gate="F1"]')?.textContent).toContain('Spec version 2 of &F1');
    expect(approveButton(scene.root)?.textContent).toContain('Approve version 2');
    expect(scene.claims.at(-1)).toEqual([SPEC_APPROVE]);
    expect(scene.calls[0]).toMatchObject({ route: SPEC, init: { params: { taskId: 'F1' } } });
  });

  it('presses the task page’s own call with the version it read, and tells the row only on a yes', async () => {
    const scene = await draw({ [SPEC]: stateOf(), [APPROVE]: said });
    await interact(() => approveButton(scene.root)?.click());
    await settleUntil(
      () => scene.done.length === 1,
      () => 'not done',
      interact,
    );
    const press = scene.calls.find(call => call.route === APPROVE);
    expect(press?.init).toMatchObject({ params: { taskId: 'F1' }, body: { version: 2 } });
    expect(scene.done).toHaveLength(1);
  });

  it('hands the daemon’s sentence to the tab on a refusal, keeps the button, does not tell the row, and reads the state again', async () => {
    let version = 2;
    const scene = await draw({
      [SPEC]: () => stateOf({ version }),
      [APPROVE]: () => {
        version = 3;
        throw Object.assign(new Error('F1 holds spec version 3, not 2: read it again'), {
          status: 409,
          code: 'version-conflict',
        });
      },
    });
    await interact(() => approveButton(scene.root)?.click());
    await settleUntil(
      () => shown(scene) !== null,
      () => JSON.stringify(scene.outcomes),
      interact,
    );
    expect(shown(scene)).toBe('F1 holds spec version 3, not 2: read it again');
    expect(scene.outcomes.at(-1)?.task).toBe('F1');
    // The panel draws no sentence of its own: the tab owns it.
    expect(scene.root.querySelector('[role="alert"]')).toBeNull();
    expect(scene.done).toEqual([]);
    await settleUntil(
      () => scene.root.querySelector('[data-spec-gate]')?.textContent?.includes('Spec version 3') === true,
      () => scene.root.textContent ?? '',
      interact,
    );
    expect(scene.calls.filter(call => call.route === SPEC).length).toBeGreaterThan(1);
  });

  it('draws nothing, and claims nothing, when no yes is awaited, when it is not this caller’s to say, or when the board cannot say', async () => {
    for (const answers of [
      { [SPEC]: stateOf({ state: 'approved', canApprove: false }) },
      { [SPEC]: stateOf({ state: 'waiting-lead', approver: 'lead', canApprove: false }) },
      { [SPEC]: stateOf({ canApprove: false }) },
      { [SPEC]: stateOf({ state: 'none', version: null, canApprove: false }) },
      { [SPEC]: { nonsense: true } },
      {},
    ]) {
      const scene = await draw(answers);
      expect(scene.root.querySelector('[data-spec-gate]')).toBeNull();
      expect(approveButton(scene.root)).toBeNull();
      expect(scene.claims.flat()).toEqual([]);
      await view?.unmount();
      view = null;
    }
  });

  it('takes the first linked task whose spec waits, and draws nothing for an agenda about no task', async () => {
    const scene = await draw(
      {
        [SPEC]: ({ init }: { init?: { params?: Record<string, string> } }) =>
          init?.params?.taskId === 'F2'
            ? stateOf({ task: { id: 'F2' }, version: 5 })
            : stateOf({ state: 'none', canApprove: false }),
      },
      ['F1', 'F2'],
    );
    expect(scene.root.querySelector('[data-spec-gate="F2"]')?.textContent).toContain('Spec version 5 of &F2');
    await view?.unmount();
    view = null;
    const none = await draw({ [SPEC]: stateOf() }, []);
    expect(none.root.querySelector('[data-spec-gate]')).toBeNull();
    expect(none.calls).toEqual([]);
  });
});

describe('only the agenda that IS the spec’s yes gets the control', () => {
  it('draws nothing, and claims nothing, on another agenda about the same task (a plain Yes/No, one with an option called approve)', async () => {
    const scene = await draw({ [SPEC]: stateOf() }, ['F1'], 'A9');
    expect(scene.root.querySelector('[data-spec-gate]')).toBeNull();
    expect(approveButton(scene.root)).toBeNull();
    expect(scene.claims.flat()).toEqual([]);
  });

  it('draws nothing when the daemon names no agenda for the yes (an agenda of a replaced version, or Asks could not say)', async () => {
    for (const answers of [{ [SPEC]: stateOf({ agenda: 'A6' }) }, { [SPEC]: stateOf({ agenda: undefined }) }]) {
      const scene = await draw(answers);
      expect(scene.root.querySelector('[data-spec-gate]')).toBeNull();
      expect(scene.claims.flat()).toEqual([]);
      await view?.unmount();
      view = null;
    }
  });

  it('with several linked tasks takes the one whose yes this agenda is, and presses on that task', async () => {
    const scene = await draw(
      {
        [SPEC]: ({ init }: { init?: { params?: Record<string, string> } }) =>
          init?.params?.taskId === 'F3'
            ? stateOf({ task: { id: 'F3' }, version: 7, agenda: 'A5' })
            : stateOf({ task: { id: init?.params?.taskId }, version: 2, agenda: 'A8' }),
        [APPROVE]: said,
      },
      ['F1', 'F2', 'F3'],
    );
    expect(scene.root.querySelector('[data-spec-gate="F3"]')?.textContent).toContain('Spec version 7 of &F3');
    await interact(() => approveButton(scene.root)?.click());
    await settleUntil(
      () => scene.done.length === 1,
      () => 'not done',
      interact,
    );
    expect(scene.calls.find(call => call.route === APPROVE)?.init).toMatchObject({
      params: { taskId: 'F3' },
      body: { version: 7 },
    });
  });
});

describe('a refusal is still told to the tab when the gate has gone', () => {
  const refuse = (status: number, message: string, code: string) => () => {
    throw Object.assign(new Error(message), { status, code });
  };

  it('keeps “already approved” on the row after the refreshed state says approved', async () => {
    let approved = false;
    const scene = await draw({
      [SPEC]: () => (approved ? stateOf({ state: 'approved', canApprove: false, agenda: undefined }) : stateOf()),
      [APPROVE]: () => {
        approved = true;
        throw Object.assign(
          new Error('&F1 has no spec waiting for a yes (it is approved already): write one with `fy task spec`'),
          {
            status: 400,
            code: 'invalid',
          },
        );
      },
    });
    await interact(() => approveButton(scene.root)?.click());
    await settleUntil(
      () => shown(scene) !== null,
      () => JSON.stringify(scene.outcomes),
      interact,
    );
    await settleUntil(
      () => scene.root.querySelector('[data-spec-gate]') === null,
      () => scene.root.textContent ?? '',
      interact,
    );
    expect(shown(scene)).toContain('it is approved already');
    expect(approveButton(scene.root)).toBeNull();
    expect(scene.claims.at(-1)).toEqual([]);
    expect(scene.done).toEqual([]);
  });

  it('keeps “no authority” in the owner’s words after the refreshed state says it is not this caller’s to say', async () => {
    let denied = false;
    const scene = await draw({
      [SPEC]: () => stateOf({ canApprove: !denied }),
      [APPROVE]: () => {
        denied = true;
        return refuse(403, 'only the owner approves', 'forbidden')();
      },
    });
    await interact(() => approveButton(scene.root)?.click());
    await settleUntil(
      () => scene.root.querySelector('[data-spec-gate]') === null && shown(scene) !== null,
      () => JSON.stringify(scene.outcomes),
      interact,
    );
    expect(shown(scene)).toBe('Only the owner can say yes here: only the owner approves');
  });

  it('keeps “superseded” while the refreshed state shows the new version, and a new press clears it', async () => {
    let version = 2;
    const scene = await draw({
      [SPEC]: () => stateOf({ version }),
      [APPROVE]: () => {
        if (version === 2) {
          version = 3;
          throw Object.assign(new Error('&F1 holds spec version 3, not 2: read it again'), {
            status: 409,
            code: 'version-conflict',
          });
        }
        return said;
      },
    });
    await interact(() => approveButton(scene.root)?.click());
    await settleUntil(
      () => scene.root.querySelector('[data-spec-gate]')?.textContent?.includes('Spec version 3') === true,
      () => scene.root.textContent ?? '',
      interact,
    );
    expect(shown(scene)).toContain('holds spec version 3, not 2');
    await interact(() => approveButton(scene.root)?.click());
    await settleUntil(
      () => scene.done.length === 1,
      () => 'not done',
      interact,
    );
    expect(shown(scene)).toBeNull();
  });
});

describe('what the slot hands the panel', () => {
  it('is checked at the edge: a panel with no row’s props draws nothing', () => {
    expect(
      isDecisionActionSlotProps({
        agenda: 'A1',
        tasks: [],
        claim: () => undefined,
        onDone: () => undefined,
        outcome: () => undefined,
      }),
    ).toBe(true);
    expect(
      isDecisionActionSlotProps({ agenda: 'A1', tasks: [], claim: () => undefined, onDone: () => undefined }),
    ).toBe(false);
    expect(isDecisionActionSlotProps({ agenda: 'A1' })).toBe(false);
    expect(isDecisionActionSlotProps(null)).toBe(false);
  });
});
