// Throwaway picture data: every word is made up.
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { json } from '../../unit/client/fixtures.ts';
const P = '00000000-0000-4000-8000-000000000001';
const now = Date.now();
const ago = (m: number) => new Date(now - m * 60_000).toISOString();
const zoe = { kind: 'ferret', name: 'zoe', ferret: 'zoe' };
const bytes = (t: string) => new TextEncoder().encode(t).length;
const SPEC = `# Move the garden club to the new hall

## Goal

Everyone finds the new hall on the first evening, and nobody stands in front of the old one.

## Done when

- G1: the address on the poster, the web page and the invitation is the new one
- G2: the old hall shows a sign for four weeks
- G3: every member has the new address by message

## Approach

One text for all three places, written once and copied by the printer. The sign is ordered last, when the date is sure.

| Place | Who changes it | By when |
| --- | --- | --- |
| Poster | Print shop | Friday |
| Web page | Ada | Thursday |
| Invitation | Club office | Monday |

## Decisions

- Keep the old phone number for the first month (owner)
- Print 200 posters, not 500 (lead)

## Not doing

No new logo, no new opening hours.

## Plans

- **Tell the members**: one message now, one a week before, one on the day
- **Change the places**: poster, web page, invitation, in this order
- **Put up the sign**: order it when the date is sure, take it down after four weeks

## Built check

- run: \`bun test packages/garden\` (proves G1)
- check: links (proves G3)
`;
const triage = {
  kind: 'make', size: 'medium',
  clarity: { answers: { doneCheckable: true, placeKnown: false, approachKnown: true, inputsReachable: true, noBlockingUnknowns: false, easyToUndo: true }, goalUnclear: false },
  assumptions: [{ text: 'the new hall is free on Tuesdays', blocking: true }, { text: 'the print shop keeps our files', blocking: false }],
  discovery: ['survey'], risk: { level: 'low', tags: [] }, emergency: false,
};
const row = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  format: 1, id, machineId: 'studio-box', projectId: P, laneId: 'new', lane: 'new', work: { kind: 'make', stage: 'triage' }, badges: [], kind: 'feature', title,
  summary: '', ask: { text: 'Can you move the garden club to the new hall? People should not stand in front of the wrong door.', source: 'session:zoe' }, clarifications: [], premise: '', context: '', terms: [], brief: '',
  owner: 'zoe', assignee: null, parent: null, dependsOn: [], blocked: null, dropped: null, links: { prs: [], branch: null, commits: [], docs: [] }, files: [], order: null,
  createdAt: ago(300), createdBy: zoe, history: [{ seq: 1, at: ago(300), actor: zoe, type: 'created', laneId: 'new' }], lastTouchedAt: ago(2), touchedBy: 'zoe', activity: 'idle',
  rollup: { children: 0, byCategory: { backlog: 0, active: 0, shipped: 0, verify: 0, closed: 0 }, active: 0, lastTouchedAt: null }, openAsks: [], blockedBy: [], blocks: [], shippedIn: null, askedBy: 'person', ...extra,
});
const premise = 'The club moves on the first Tuesday of the month. The old address is on every poster.';
const context = '- The new hall is two streets away\n- The old hall stays open for other clubs, so nobody there will tell people\n- The key is with the caretaker\n- Parking is free after six\n- The post office forwards letters until June';
const spec = (over = {}) => ({ version: 3, bytes: bytes(SPEC), markdown: SPEC, ...over });
const hist = [
  { seq: 1, at: ago(300), actor: zoe, type: 'created', laneId: 'new' },
  { seq: 2, at: ago(280), actor: zoe, type: 'triaged', kind: 'make', size: 'medium', risk: 'low', route: 'discovery', made: [], lane: 'discovery' },
  { seq: 3, at: ago(250), actor: zoe, type: 'staged', from: 'discovery', to: 'spec', reason: 'every open point is settled', lane: 'spec' },
  { seq: 4, at: ago(240), actor: zoe, type: 'spec-written', version: 3, bytes: bytes(SPEC), approver: 'owner' },
];
const discovery = { outcome: { outcome: 'clear' }, assumptions: [{ text: 'the new hall is free on Tuesdays', blocking: true, status: 'settled' }, { text: 'the print shop keeps our files', blocking: false, status: 'open' }] };
const pr = (number: number, state: string) => ({ url: `https://github.com/example/garden/pull/${number}`, repo: 'example/garden', number, state, draft: false, checks: 'passing', releasedIn: null, mergedAt: null, mergeSha: null, polledAt: ago(5) });
export const ROWS = [
  row('F21', 'Move the garden club', { laneId: 'doing', lane: 'doing', activity: 'active', summary: 'Three places to change, then one message to all members', premise, context,
    progress: { now: 'The poster text is at the print shop.', doneSoFar: '- Web page changed\n- Members told once', next: '- Order the sign' }, howToTest: '1. Open the web page of the club\n2. Read the address: it is the new hall',
    work: { kind: 'make', stage: 'work', triage, discovery, spec: spec({ approved: { via: 'owner', at: ago(200), by: 'owner' } }) }, history: [...hist, { seq: 5, at: ago(200), actor: { kind: 'owner' }, type: 'spec-approved', version: 3, via: 'owner', by: 'owner' }, { seq: 6, at: ago(190), actor: zoe, type: 'staged', from: 'spec', to: 'work', reason: null, lane: 'doing' }],
    terms: [{ term: 'hall', meaning: 'The room the club meets in.' }], dependsOn: [], links: { prs: [pr(12, 'open')], branch: null, commits: [], docs: ['https://example.com/new-hall'] } }),
  row('F22', 'Choose the market day', { laneId: 'spec', lane: 'spec', premise, context, work: { kind: 'make', stage: 'spec', triage, discovery, spec: spec() }, history: hist }),
  row('F23', 'Sample office move', { summary: 'Boxes, keys and one van' }),
  row('F24', 'Tell all the members', { laneId: 'done', lane: 'done', parent: { id: 'F21' }, premise, howToTest: '1. Open your messages\n2. The new address is in the first line', work: { kind: 'make', stage: 'done', triage: { ...triage, quick: undefined }, spec: spec({ approved: { via: 'lead', at: ago(200), by: 'zoe' } }) },
    progress: { now: '', doneSoFar: 'All 84 members have the new address. Two messages came back; both people were called.', next: '' }, history: [...hist, { seq: 5, at: ago(20), actor: zoe, type: 'note', text: 'done: All 84 members have the new address.' }, { seq: 6, at: ago(19), actor: zoe, type: 'staged', from: 'built', to: 'done', reason: null, lane: 'done' }] }),
  row('F25', 'Order the door sign', { parent: { id: 'F21' }, laneId: 'ready', lane: 'ready', work: { kind: 'make', stage: 'plans' } }),
  ...Array.from({ length: 30 }, (_, i) => row(`F${100 + i}`, `Invented task ${i + 1}`, { laneId: 'doing', lane: 'doing', work: { kind: 'make', stage: 'work' } })),
];
const lanes: Record<string, number> = {};
for (const r of ROWS) lanes[r.laneId] = (lanes[r.laneId] ?? 0) + 1;
const zoeOnly = ROWS.slice(0, 5);
export const taskAnswer = (request: TransportRequest): TransportAnswer | undefined => {
  if (request.method !== 'GET') return undefined;
  const q = (request.query ?? {}) as Record<string, string | undefined>;
  if (request.path === '/v1/board/find') {
    if (q.since !== undefined) return json({ v: 1, tasks: [], gone: [], reset: false, version: 1 });
    const page = (tasks: unknown[]) => json({ v: 1, tasks, next: null, version: 1, category: null });
    if (q.parent !== undefined) return page(ROWS.filter(r => (r.parent as { id: string } | null)?.id === q.parent));
    if (q.ferrets !== undefined) return page(zoeOnly.filter(r => r.parent === null));
    return page(q.visibility === 'private' ? [] : ROWS.filter(r => r.laneId === q.lane && r.parent === null));
  }
  if (request.path === '/v1/board/counts') return json({ counts: { closedHidden: 0, stale: 0, orphaned: 0, active: 1 }, lanes: { [P]: lanes }, version: 1, quarantined: [] });
  if (request.path === '/v1/board/ids') return json({ ids: ROWS.map(r => r.id) });
  const spec = /^\/v1\/board\/tasks\/([^/]+)\/spec$/u.exec(request.path)?.[1];
  if (spec !== undefined) {
    const waits = spec === 'F22';
    return json({ task: { id: spec }, stage: waits ? 'spec' : 'work', version: 3, state: waits ? 'waiting-owner' : 'approved', approver: 'owner', canApprove: waits, reasons: waits ? [{ code: 'owner-idea', text: 'You asked for it, so the plan waits for your yes.' }] : [] });
  }
  const id = /^\/v1\/board\/tasks\/([^/]+)$/u.exec(request.path)?.[1];
  if (id === undefined) return undefined;
  const found = ROWS.find(r => r.id === id);
  return found === undefined ? json({ code: 'not-found', error: 'no such task' }, 404) : json({ card: found });
};
export const CHAT = [
  { id: 'made:0', version: { epoch: 1, seq: 1 }, kind: 'user', text: 'Can you move the garden club to the new hall?', at: ago(300) },
  { id: 'made:1', version: { epoch: 1, seq: 2 }, kind: 'assistant-text', text: 'Yes. The work is on &F21, and the sign for the old hall is &F25. I start with the poster.', at: ago(290) },
];
