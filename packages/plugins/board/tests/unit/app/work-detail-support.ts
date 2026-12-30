/** Fixtures for a Work task's detail: a task with a work block, and what its loops answer, each parsed with the owning schema. */
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { specBytes } from '../../../contract/index.ts';
import { interact, must } from '@ferretry/app/testing';
import { boardTask } from './board-support.ts';

/** Presses one tab of a task's page. */
export const openTab = (root: ParentNode, key: string): Promise<unknown> =>
  interact(() => must(root.querySelector<HTMLButtonElement>(`[data-task-tab="${key}"]`), `the tab ${key}`).click());
/** The tabs a task's page has, by key, and the one that is open. */
export const tabsOf = (root: ParentNode): { readonly there: readonly string[]; readonly open: string | undefined } => ({
  there: [...root.querySelectorAll('[data-task-tab]')].map(tab => tab.getAttribute('data-task-tab') ?? ''),
  open: root.querySelector('[data-task-page]')?.getAttribute('data-task-page') ?? undefined,
});

export const SPEC_TEXT = '# Spec\n\n## Goal\n\nRefuse a blank name.\n';
const WHEN = '2026-08-01T09:00:00.000Z';
const ACTOR = { kind: 'ferret', name: 'mvuc7tsf-0c3d50df', ferret: 'mvuc7tsf-0c3d50df' } as const;

export const CREATED = { seq: 1, at: WHEN, actor: ACTOR, type: 'created', laneId: 'new' } as const;

export const TRIAGE = {
  kind: 'make',
  size: 'small',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: false,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [{ text: 'the store keeps names', blocking: false }],
  discovery: ['survey'],
  risk: { level: 'medium', tags: ['data'] },
  performance: { params: ['latency', 'memory'], mode: 'felt' },
  emergency: false,
} as const;

/** A Work task at the spec stage with the given spec version and (optionally) its approval and history. */
export const specTask = (
  extra: Record<string, unknown> = {},
  work: Record<string, unknown> = {},
  history: unknown[] = [],
) =>
  boardTask('F1', {
    work: {
      kind: 'make',
      stage: 'spec',
      triage: TRIAGE,
      spec: { version: 2, bytes: specBytes(SPEC_TEXT), markdown: SPEC_TEXT },
      ...work,
    },
    history: [
      CREATED,
      { seq: 2, at: WHEN, actor: ACTOR, type: 'spec-written', version: 1, bytes: 10, approver: 'owner' },
      { seq: 3, at: WHEN, actor: ACTOR, type: 'spec-approved', version: 1, via: 'owner', by: 'owner' },
      {
        seq: 4,
        at: WHEN,
        actor: ACTOR,
        type: 'superseded',
        fromVersion: 1,
        toVersion: 2,
        from: 'work',
        words: 'cheaper please',
        stopped: [],
        retriage: [],
        lane: 'ready',
      },
      { seq: 5, at: WHEN, actor: ACTOR, type: 'spec-written', version: 2, bytes: 40, approver: 'owner' },
      ...history,
    ],
    ...extra,
  });

/** What the daemon says about where the yes stands (`GET .../spec`), for a task at spec; `over` changes any field. */
export const specState = (over: Record<string, unknown> = {}) => ({
  task: { id: 'F1' },
  stage: 'spec',
  version: 2,
  state: 'waiting-owner',
  approver: 'owner',
  canApprove: true,
  reasons: [{ code: 'owner-idea', text: 'the owner asked for it' }],
  ...over,
});

/** Lets the view stand still for the half second a press needs: real time goes by, a little more than the wait itself. */
export const stoodStill = (): Promise<unknown> =>
  interact(async () => {
    // Read when it is called: this file stands before the DOM does in most rows, and the view's own modules need one.
    const { APPROVE_SETTLE_MS } = await import('../../../app/views/spec-document.tsx');
    await new Promise<void>(resolve => setTimeout(resolve, APPROVE_SETTLE_MS + 100));
  });

/** A window that cannot say what is in sight: nothing waits there for the end of a text, so a row can ask about the yes itself. Gives the way back. */
export const withoutSight = (): (() => void) => {
  const putBack = rememberOwn(globalThis, 'IntersectionObserver');
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
  return putBack;
};
