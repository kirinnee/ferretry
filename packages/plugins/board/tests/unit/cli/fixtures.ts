import {
  type BoardProject,
  type BoardProjectsResponse,
  type BoardResponse,
  BoardResponseSchema,
  type TaskEvent,
  type TaskResponse,
  type TaskView,
  CardViewSchema,
  type PrLink,
  PrLinkSchema,
} from '../../../contract/index.ts';
import type { FerretDirectoryEntry } from '../../../cli/lib/ports.ts';

export const FERRETRY_ID = '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a10';
export const OTHER_ID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

export const DENISHA = 'sess-denisha-0001';
export const KIRIN = 'sess-kirin-0002';
export const ANON = 'sess-anon-0003';

export const AT = '2026-01-02T03:04:05.000Z';

export const directory: readonly FerretDirectoryEntry[] = [
  { id: DENISHA, name: 'denisha' },
  { id: KIRIN, name: 'Kirin' },
  { id: ANON, name: undefined },
];

export const project = (overrides: Partial<BoardProject> = {}): BoardProject => ({
  id: FERRETRY_ID as BoardProject['id'],
  name: 'Ferretry',
  path: '/work/ferretry',
  ...overrides,
});

export const otherProject = (overrides: Partial<BoardProject> = {}): BoardProject =>
  project({
    id: OTHER_ID as BoardProject['id'],
    name: 'Other',
    path: '/work/other',
    ...overrides,
  });

export const listing = (overrides: Partial<BoardProjectsResponse> = {}): BoardProjectsResponse => ({
  projects: [project({ id: 'unfiled' as BoardProject['id'], name: 'Unfiled', path: null }), project()],
  current: null,
  ...overrides,
});

export const pr = (overrides: Partial<PrLink> = {}): PrLink =>
  PrLinkSchema.parse({
    url: 'https://github.com/kirinnee/ferretry/pull/42',
    number: 42,
    repo: 'kirinnee/ferretry',
    state: 'open',
    draft: false,
    checks: 'passing',
    mergedAt: null,
    mergeSha: null,
    releasedIn: null,
    polledAt: AT,
    ...overrides,
  });

export const mergedPr = (overrides: Partial<PrLink> = {}): PrLink =>
  pr({ state: 'merged', mergedAt: AT, mergeSha: 'a'.repeat(40), ...overrides });

const created = (): TaskEvent => ({
  seq: 1,
  at: AT,
  actor: { kind: 'ferret', name: DENISHA, ferret: DENISHA },
  type: 'created',
  laneId: 'new',
});

/** A valid task, checked against the wire schema so a fixture can never drift from what the daemon sends. */
export const boardTask = (overrides: Partial<TaskView> = {}): TaskView =>
  CardViewSchema.parse({
    format: 1,
    id: 'F1',
    machineId: 'mac',
    projectId: FERRETRY_ID,
    laneId: 'new',
    kind: 'feature',
    title: 'Rename the widget',
    summary: '',
    ask: { text: 'rename it please', source: 'chat://1' },
    clarifications: [],
    premise: '',
    context: '',
    terms: [],
    brief: '',
    owner: DENISHA,
    assignee: null,
    parent: null,
    dependsOn: [],
    blocked: null,
    dropped: null,
    work: { kind: 'make', stage: 'triage' },
    links: { prs: [], branch: null, commits: [], docs: [] },
    files: [],
    order: null,
    createdAt: AT,
    createdBy: { kind: 'ferret', name: DENISHA, ferret: DENISHA },
    history: [created()],
    lastTouchedAt: null,
    touchedBy: null,
    activity: 'idle',
    rollup: {
      children: 0,
      byCategory: { backlog: 0, active: 0, shipped: 0, verify: 0, closed: 0 },
      active: 0,
      lastTouchedAt: null,
    },
    lane: 'new',
    badges: [],
    openAsks: [],
    blockedBy: [],
    blocks: [],
    shippedIn: null,
    ...overrides,
  });

export const counts = (overrides: Partial<BoardResponse['counts']> = {}): BoardResponse['counts'] => ({
  privateHidden: 0,
  closedHidden: 0,
  stale: 0,
  orphaned: 0,
  active: 0,
  ...overrides,
});

export const response = (overrides: Partial<BoardResponse> = {}): BoardResponse =>
  BoardResponseSchema.parse({
    projectId: FERRETRY_ID,
    cards: [],
    counts: counts(),
    nextCursor: null,
    quarantined: [],
    ...overrides,
  });

export const taskResponse = (task: TaskView = boardTask()): TaskResponse => ({ card: task });
