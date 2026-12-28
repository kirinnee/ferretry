/** Fixtures for a Work task's detail: a task with a work block, and what its loops answer, each parsed with the owning schema. */
import { specBytes } from '../../../../../board/contract/index.ts';
import { boardTask } from '../../../../../board/tests/unit/app/board-support.ts';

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
