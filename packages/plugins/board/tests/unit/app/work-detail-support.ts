/** Fixtures for a Work task's detail: a task with a work block, and what its loops answer, each parsed with the owning schema. */
import { afterEach, beforeEach } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { specBytes } from '../../../contract/index.ts';
import { installManualClock, interact, type ManualClock, must } from '@ferretry/app/testing';
import { APPROVE_SETTLE_MS } from '../../../app/views/spec-document.tsx';
import { boardTask, flush } from './board-support.ts';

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

let clock: ManualClock | undefined;
/** For a file whose rows press Approve: its time goes by hand. */
export const timeByHand = (): void => {
  beforeEach(() => {
    clock = installManualClock();
  });
  afterEach(() => {
    clock?.restore();
    clock = undefined;
  });
};
/** Lets so much time go by, in a file with {@link timeByHand}; without a number the moment a view stands still before a press counts. */
export const stoodStill = (ms: number = APPROVE_SETTLE_MS): Promise<unknown> =>
  interact(async () => {
    // What changed is drawn first: only then the moment begins.
    await flush();
    must(clock, 'a clock').advance(ms);
    await flush();
  });

/** A window that cannot say what is in sight: nothing waits there for the end of a text, so a row can ask about the yes itself. Gives the way back. */
export const withoutSight = (): (() => void) => {
  const putBack = rememberOwn(globalThis, 'IntersectionObserver');
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
  return putBack;
};
