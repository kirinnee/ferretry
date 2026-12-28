/** The board fixtures the warden's tests build tasks from: the classic lanes and a stored task, in Board's own types. */
import { type Task, workLaneOfTask } from '@ferretry/plugin-board/contract';
import type { Instant } from '@ferretry/std';

export const PROJECT = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-07-31T12:00:00.000Z' as Instant;

const ferret = (id: string) => ({ kind: 'ferret' as const, name: id, ferret: id });

/** The stage (and whether a ferret holds it) of each lane name the tests spell; the lane itself is derived from the stage. */
const STAGES: Readonly<
  Record<string, { readonly stage: 'triage' | 'spec' | 'work' | 'built' | 'done'; readonly held?: true }>
> = {
  new: { stage: 'triage' },
  todo: { stage: 'triage' },
  plan: { stage: 'spec' },
  spec: { stage: 'spec' },
  implement: { stage: 'work', held: true },
  doing: { stage: 'work', held: true },
  review: { stage: 'built' },
  merged: { stage: 'built' },
  released: { stage: 'built' },
  tested: { stage: 'built' },
  closed: { stage: 'done' },
  done: { stage: 'done' },
};

/** A stored task: `F1` by ferret `lead`, in Triage (stage triage), unless told otherwise (`laneId` names the lane it should read as). */
export const task = (given: Omit<Partial<Task>, 'laneId'> & { readonly laneId?: string } = {}): Task => {
  const { laneId: named, ...overrides } = given;
  const id = overrides.id ?? 'F1';
  const fixture = named === undefined ? undefined : STAGES[named];
  const work: Task['work'] = overrides.work ?? { kind: 'make', stage: fixture?.stage ?? 'triage' };
  const assignee = 'assignee' in overrides ? (overrides.assignee ?? null) : fixture?.held === true ? 'worker' : null;
  const laneId = workLaneOfTask({ work, assignee });
  return {
    format: 1,
    id,
    machineId: 'machine-1',
    projectId: PROJECT,
    laneId,
    kind: 'feature',
    title: 'Board store',
    summary: '',
    ask: { text: 'build the board', source: 'owner' },
    clarifications: [],
    premise: '',
    context: '',
    terms: [],
    brief: '',
    howToTest: '',
    owner: 'lead',
    assignee,
    parent: null,
    dependsOn: [],
    blocked: null,
    dropped: null,
    work,
    links: { prs: [], branch: null, commits: [], docs: [] },
    files: [],
    order: null,
    createdAt: NOW,
    createdBy: ferret('lead'),
    history: [{ seq: 1, at: NOW, actor: ferret('lead'), type: 'created', laneId }],
    ...overrides,
  };
};
