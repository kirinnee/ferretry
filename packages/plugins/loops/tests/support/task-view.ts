import { CardViewSchema } from '@ferretry/plugin-board/contract';

const AT = '2026-12-20T09:00:00.000Z';
const LEAD = 'mvudnuly-ec442385';
const actor = { kind: 'ferret', name: LEAD, ferret: LEAD } as const;

/** A valid task as a daemon serves it; `extra` overrides any field. */
export const taskView = (id: string, extra: Record<string, unknown> = {}) =>
  CardViewSchema.parse({
    format: 1,
    id,
    machineId: 'box',
    projectId: '00000000-0000-4000-8000-000000000001',
    laneId: 'doing',
    lane: 'doing',
    work: { kind: 'make', stage: 'work' },
    badges: [],
    kind: 'feature',
    title: id,
    summary: '',
    ask: { text: 'do it', source: `session:${LEAD}` },
    clarifications: [],
    premise: '',
    context: '',
    terms: [],
    brief: '',
    owner: LEAD,
    assignee: null,
    parent: null,
    dependsOn: [],
    blocked: null,
    dropped: null,
    links: { prs: [], branch: null, commits: [], docs: [] },
    files: [],
    order: null,
    createdAt: AT,
    createdBy: actor,
    history: [{ seq: 1, at: AT, actor, type: 'created', laneId: 'new' }],
    lastTouchedAt: AT,
    touchedBy: LEAD,
    activity: 'active',
    rollup: {
      children: 0,
      byCategory: { backlog: 0, active: 0, shipped: 0, verify: 0, closed: 0 },
      active: 0,
      lastTouchedAt: null,
    },
    openAsks: [],
    blockedBy: [],
    blocks: [],
    shippedIn: null,
    askedBy: 'person',
    ...extra,
  });
