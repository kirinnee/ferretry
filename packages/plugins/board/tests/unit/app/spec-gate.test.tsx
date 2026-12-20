/**
 * THE SPEC GATE ON THE TOPIC PAGE'S DECISIONS ROW (Work E16, slot `agenda.decision-action`): "Spec version N" and an Approve only when the
 * daemon says the yes is awaited AND this caller's would be taken; the press is the task page's own call; the row hears `onDone` only on a yes;
 * a refusal is the daemon's sentence and the state is read again; every other state draws nothing and gives the agenda's own button back.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent, Suspense } from 'react';
import { isDecisionActionSlotProps, SPEC_APPROVE } from '../../../contract/index.ts';
import { createSurfaces } from '../../../app/views/surfaces.tsx';
import { boardTask, laneSetFor } from './board-support.ts';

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
  ...over,
});

const said = {
  task: boardTask('F1'),
  laneSet: laneSetFor(),
  made: [],
  approval: { state: 'approved', approver: 'owner', reasons: [] },
  retriage: [],
};

interface Scene {
  readonly calls: { route: string; init?: { params?: Record<string, string>; body?: unknown } }[];
  readonly claims: (readonly string[])[];
  readonly done: number[];
  readonly root: HTMLElement;
}

const draw = async (
  answers: Record<string, unknown | ((call: { init?: { body?: unknown } }) => unknown)>,
  tasks: readonly string[] = ['F1'],
): Promise<Scene> => {
  const calls: Scene['calls'] = [];
  const claims: (readonly string[])[] = [];
  const done: number[] = [];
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
      Suspense,
      { fallback: null },
      createElement(panel, {
        subject: 'A5',
        agenda: 'A5',
        topic: 'A1',
        tasks,
        stamp: 's1',
        claim: (ids: readonly string[]) => void claims.push(ids),
        onDone: () => void done.push(done.length),
      } as PanelProps),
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
  return { calls, claims, done, root };
};

const approveButton = (root: HTMLElement): HTMLButtonElement | null =>
  root.querySelector<HTMLButtonElement>('.fy-work-approve button');

describe('the spec gate', () => {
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

  it('shows the daemon’s sentence on a refusal, keeps the button, does not tell the row, and reads the state again', async () => {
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
      () => scene.root.querySelector('[role="alert"]') !== null,
      () => scene.root.textContent ?? '',
      interact,
    );
    expect(scene.root.querySelector('[role="alert"]')?.textContent).toBe(
      'F1 holds spec version 3, not 2: read it again',
    );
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

describe('what the slot hands the panel', () => {
  it('is checked at the edge: a panel with no row’s props draws nothing', () => {
    expect(
      isDecisionActionSlotProps({ agenda: 'A1', tasks: [], claim: () => undefined, onDone: () => undefined }),
    ).toBe(true);
    expect(isDecisionActionSlotProps({ agenda: 'A1' })).toBe(false);
    expect(isDecisionActionSlotProps(null)).toBe(false);
  });
});
