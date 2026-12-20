/** Fixtures for a Work task's detail: a task with a work block, and what its loops answer, each parsed with the owning schema. */
import { RoundRunRowSchema, RoundsAnswerSchema, WatchRowSchema } from '@ferretry/plugin-loops/contract';
import { specBytes } from '../../../contract/index.ts';
import { boardTask } from './board-support.ts';

export const SPEC_TEXT = '# Spec\n\n## Goal\n\nRefuse a blank name.\n';
const WHEN = '2026-08-01T09:00:00.000Z';
const ACTOR = { kind: 'ferret', name: 'mvuc7tsf-0c3d50df', ferret: 'mvuc7tsf-0c3d50df' } as const;

export const CREATED = { seq: 1, at: WHEN, actor: ACTOR, type: 'created', laneId: 'todo' } as const;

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

const SHA = 'a'.repeat(40);
const finding = (id: string, evidence: { kind: string; detail: string }[], extra: Record<string, unknown> = {}) => ({
  id,
  issue: `iss-${id}`,
  reviewer: 'codex-1',
  lens: 'edge-cases',
  severity: 'high',
  text: `Problem ${id}`,
  evidence,
  outsideDiff: false,
  ...extra,
});

export const ROUNDS = RoundsAnswerSchema.parse({
  task: 'F1',
  rounds: [1, 2],
  round: {
    n: 2,
    headSha: SHA,
    state: 'reviewing',
    startedAt: 1,
    endedAt: null,
    missed: false,
    checkpoint: null,
    roles: [],
    findings: [
      finding('fnd-1', [{ kind: 'test', detail: 'blank.test' }], { file: 'a.ts', line: 3 }),
      finding('fnd-2', [{ kind: 'code-reading', detail: 'looks off' }], { severity: 'medium', file: 'b.ts' }),
      finding('fnd-3', [], { severity: 'low' }),
    ],
    verdicts: [
      { reviewer: 'codex-1', sha: SHA, verdict: 'blocked', visit: 0 },
      { reviewer: 'codex-1', sha: SHA, verdict: 'ready', visit: 1 },
    ],
  },
  issues: [],
  rulings: [],
  more: { findings: null, rulings: null },
});

export const RUN = RoundRunRowSchema.parse({
  task: 'F1',
  project: 'unfiled',
  lead: 'fy-lead',
  state: 'tripped',
  reason: 'the same need came back three rounds',
  config: { folder: '/tmp/work', runtimes: { builder: 'claude-a', reviewers: ['codex-b'] } },
  startedAt: 1,
  endedAt: null,
  generation: 1,
});

export const WATCH = WatchRowSchema.parse({
  task: 'F1',
  state: 'active',
  approval: 'approved',
  digest: 'f'.repeat(64),
  lead: 'fy-lead',
  creator: 'owner',
  spec: {
    probe: { kind: 'command', target: 'true', timeoutSec: 10 },
    everySec: 60,
    window: 'forever',
    rules: [{ kind: 'exit-nonzero' }],
    wake: 'fy-lead',
    decisionApi: false,
    modelFilter: false,
  },
  stats: { checks: 12, wakes: 1, quietRun: 4, startedAt: WHEN, lastRunAt: WHEN, failuresInARow: 0 },
  brokenReported: false,
  window: { state: 'running', canProve: false },
  recent: [
    { tickAt: WHEN, at: WHEN, outcome: 'quiet', reason: 'quiet' },
    { tickAt: WHEN, at: WHEN, outcome: 'wake', reason: 'exit 1' },
  ],
});
