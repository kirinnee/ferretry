/**
 * THE ROLL-UP AS LIST ROWS AND AS A CONDITIONAL READ, through the real dispatcher, the manifest's own descriptors and the
 * real handlers: `view=summary` leaves off the long prose a list card never draws (an item and each revision's `previous`),
 * with no view every item is whole (the CLI and the connector read it so), and the page is tagged by a digest of the exact
 * JSON served, so a device that holds it is answered `304` until something an item says moves.
 */
import { expect, test } from 'bun:test';
import { AskBoardSnapshotSchema, AskItemSchema, type AsksApi, INPUT_LIST_SUBJECT } from '@ferretry/core-asks/contract';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import {
  type ApiRequest,
  type ApiResponse,
  type FerretId,
  type PluginId,
  headersFrom,
} from '@ferretry/kernel/contract';
import { Dispatcher, type MountedRoute } from '@ferretry/kernel/host';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { AGENDA_SUMMARY_OMITS, DAEMON_AGENDA_ID } from '../../../contract/index.ts';
import { MachineAgendaView } from '../../../daemon/lib/machine-agenda.ts';
import { AgendaRollup } from '../../../daemon/lib/rollup.ts';
import { agendaRoutes, type AgendaRouteParts } from '../../../daemon/routes.ts';
import manifest from '../../../manifest.ts';

const AT = '2026-12-02T10:00:00.000Z';
const prose = (seed: string, chars: number): string => `- ${seed} point `.repeat(Math.ceil(chars / 12)).slice(0, chars);

const lead = (id: string, extra: Record<string, unknown> = {}) =>
  AskItemSchema.parse({
    id,
    subject: `Which region goes next for release ${id}?`,
    why: 'The order decides who is paged first.',
    howToResolve: 'Answer in words, or name a region.',
    premise: prose('premise', 15_000),
    decided: prose('decided', 15_000),
    stillOpen: prose('open', 15_000),
    impact: prose('impact', 15_000),
    context: prose('context', 60_000),
    whereWeAre: prose('where', 20_000),
    ask: { kind: 'multiple-choice', options: [{ label: 'EU' }, { label: 'US' }] },
    source: 'question',
    sourceRef: null,
    raisedBy: 'agent',
    raisedBySession: 'lead',
    raisedByName: null,
    waitingSince: AT,
    ...extra,
  });

const board = (sessionId: string, items: ReturnType<typeof lead>[]) =>
  AskBoardSnapshotSchema.parse({
    v: 1,
    sessionId,
    items,
    resolved: [],
    count: items.length,
    parseErrors: 0,
    updatedAt: AT,
  });

function world(boards: { current: ReturnType<typeof board>[] }) {
  const asks = {
    snapshots: async () => boards.current,
    ownerAction: async () => boards.current[0],
  } as unknown as Pick<AsksApi, 'snapshots' | 'ownerAction'>;
  const handlers = agendaRoutes({
    rollup: new AgendaRollup(asks),
    machine: new MachineAgendaView(asks, DAEMON_AGENDA_ID as FerretId),
  } as AgendaRouteParts);
  const routes: MountedRoute[] = (manifest.actions?.routes ?? [])
    .filter(route => route.key in handlers)
    .map(route => ({
      ...route,
      owner: { plugin: 'agenda' as PluginId, title: 'Agenda', serving: () => ({ kind: 'serving' as const }) },
      handle: handlers[route.key as keyof typeof handlers],
    }));
  const dispatcher = new Dispatcher(
    {
      admission: () => new StandInAdmission(() => ownerStanding('cli')),
      outputGuard: () => undefined,
      version: '5.0.0',
    },
    { routes, sockets: [], memberRoutes: [] },
  );
  return async (view?: 'summary', ifNoneMatch?: string): Promise<ApiResponse> => {
    const request: ApiRequest = {
      method: 'GET',
      path: '/v1/agenda/open',
      query: new Map(view === undefined ? [] : [['view', [view]]]),
      headers: headersFrom(ifNoneMatch === undefined ? {} : { 'if-none-match': ifNoneMatch }),
      arrival: testArrival(owner()),
      text: async () => '',
    };
    return await dispatcher.dispatch(request);
  };
}

type Page = { sessions: { sessionId: string; items: Record<string, unknown>[] }[] };

test('with no view every item is whole: the CLI and the connector read the full prose', async () => {
  const read = world({ current: [board('lead', [lead('A1')])] });
  const page = JSON.parse((await read()).body) as Page;
  for (const field of ['premise', 'decided', 'stillOpen', 'impact', 'context', 'whereWeAre'])
    expect(typeof page.sessions[0]?.items[0]?.[field]).toBe('string');
});

test('view=summary leaves off the long prose of an item and of each revision, and keeps what a card draws and answers with', async () => {
  const edited = lead('A1', {
    askVersion: 3,
    revisions: [
      {
        at: AT,
        by: 'agent',
        changed: ['subject', 'premise'],
        previous: { subject: 'Older', premise: prose('p', 5_000) },
      },
    ],
  });
  const read = world({ current: [board('lead', [edited])] });
  const page = JSON.parse((await read('summary')).body) as Page;
  const item = page.sessions[0]?.items[0] as Record<string, unknown>;
  for (const field of AGENDA_SUMMARY_OMITS) expect(item).not.toHaveProperty(field);
  expect(item).toMatchObject({
    id: 'A1',
    askVersion: 3,
    why: 'The order decides who is paged first.',
    waitingSince: AT,
    ask: { kind: 'multiple-choice', options: [{ label: 'EU' }, { label: 'US' }] },
  });
  const revision = (item.revisions as { changed: string[]; previous: Record<string, unknown> }[])[0];
  expect(revision?.changed).toEqual(['subject', 'premise']);
  expect(revision?.previous).toEqual({ subject: 'Older' });
});

test('the summary page of a lead board of ten long asks fits 16 KiB; the whole page is over a megabyte', async () => {
  const items = Array.from({ length: 10 }, (_, index) => lead(`A${String(index + 1)}`));
  const read = world({ current: [board('lead', items)] });
  const summary = (await read('summary')).body;
  const whole = (await read()).body;
  expect(summary.length).toBeLessThan(16 * 1024);
  expect(whole.length).toBeGreaterThan(1_000_000);
});

test('an input card still carries the list’s fixed words in a summary row', async () => {
  const card = lead('A1', {
    kind: 'input',
    input: { requestId: 'b'.repeat(32) },
    ask: undefined,
    sourceRef: 'b'.repeat(32),
    subject: 'Allow pasting sealed:vercel into PROD_DB_PASSWORD',
    context: 'The agent says: please paste it',
  });
  const read = world({ current: [board('lead', [card])] });
  const answered = (await read('summary')).body;
  expect(answered).toContain(INPUT_LIST_SUBJECT);
  expect(answered).not.toContain('PROD_DB_PASSWORD');
});

test('the page is tagged by its exact JSON: a held tag is answered 304 with no body, a moved item gets a new tag', async () => {
  const boards = { current: [board('lead', [lead('A1')])] };
  const read = world(boards);
  const first = await read('summary');
  const tag = first.headers.get('etag');
  expect(first.status).toBe(200);
  expect(tag).toMatch(/^"/u);

  const held = await read('summary', tag ?? '');
  expect(held.status).toBe(304);
  expect(held.body).toBe('');
  expect(held.headers.get('etag')).toBe(tag ?? '');

  // The same tag asked of the whole page is not a match: the tag follows the bytes, not the route.
  expect((await read(undefined, tag ?? '')).status).toBe(200);

  boards.current = [board('lead', [lead('A1', { why: 'The order changed.' })])];
  const moved = await read('summary', tag ?? '');
  expect(moved.status).toBe(200);
  expect(moved.headers.get('etag')).not.toBe(tag);
});

test('the roll-up is kept on the device and is no longer noStore, with its at-rest reason written beside it', () => {
  const route = (manifest.actions?.routes ?? []).find(each => each.key === 'GET /v1/agenda/open');
  expect(route?.keep).toBe(true);
  expect(route?.noStore).not.toBe(true);
  const source = require('node:fs').readFileSync(
    new URL('../../../manifest/actions/10-roll-up.actions.ts', import.meta.url),
    'utf8',
  ) as string;
  expect(source).toContain('AT-REST REASON FOR `keep: true`');
});
