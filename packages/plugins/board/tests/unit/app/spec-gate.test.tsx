/**
 * THE SPEC GATE ON THE TOPIC PAGE'S DECISIONS ROW (Work E16, slot `agenda.decision-action`): "Spec version N" and the way to that plan, only when
 * the daemon says the yes is awaited AND this caller's would be taken. The yes is said under the text, never on a row that shows none of it; every
 * other state draws nothing and gives the agenda's own button back.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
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

interface Scene {
  readonly calls: { route: string; init?: { params?: Record<string, string>; body?: unknown } }[];
  readonly claims: (readonly string[])[];
  readonly root: HTMLElement;
}

const draw = async (
  answers: Record<string, unknown | ((call: { init?: { body?: unknown } }) => unknown)>,
  tasks: readonly string[] = ['F1'],
  agenda = 'A5',
): Promise<Scene> => {
  const calls: Scene['calls'] = [];
  const claims: (readonly string[])[] = [];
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
        subject: agenda,
        agenda,
        topic: 'A1',
        tasks,
        stamp: 's1',
        claim: (ids: readonly string[]) => void claims.push(ids),
        onDone: () => undefined,
        outcome: () => undefined,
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
  return { calls, claims, root };
};

const way = (root: HTMLElement): HTMLAnchorElement | null =>
  root.querySelector<HTMLAnchorElement>('[data-spec-gate] a');

describe('the spec gate', () => {
  it('shows the version and the way to the plan when the owner’s yes is awaited, no Approve, and claims the agenda’s own approve option', async () => {
    const scene = await draw({ [SPEC]: stateOf() });
    expect(scene.root.querySelector('[data-spec-gate="F1"]')?.textContent).toContain('Spec version 2 of &F1');
    expect(way(scene.root)?.textContent).toBe('Read the plan');
    expect(way(scene.root)?.getAttribute('href')).toContain('F1');
    // Nothing on the row says yes to a text it does not show.
    expect(scene.root.querySelector('button')).toBeNull();
    expect(scene.claims.at(-1)).toEqual([SPEC_APPROVE]);
    expect(scene.calls[0]).toMatchObject({ route: SPEC, init: { params: { taskId: 'F1' } } });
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
      expect(way(scene.root)).toBeNull();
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
    expect(way(scene.root)).toBeNull();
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

  it('with several linked tasks takes the one whose yes this agenda is, and leads to that task', async () => {
    const scene = await draw(
      {
        [SPEC]: ({ init }: { init?: { params?: Record<string, string> } }) =>
          init?.params?.taskId === 'F3'
            ? stateOf({ task: { id: 'F3' }, version: 7, agenda: 'A5' })
            : stateOf({ task: { id: init?.params?.taskId }, version: 2, agenda: 'A8' }),
      },
      ['F1', 'F2', 'F3'],
    );
    expect(scene.root.querySelector('[data-spec-gate="F3"]')?.textContent).toContain('Spec version 7 of &F3');
    expect(way(scene.root)?.getAttribute('href')).toContain('F3');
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
