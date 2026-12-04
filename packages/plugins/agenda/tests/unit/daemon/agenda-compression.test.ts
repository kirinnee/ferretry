/**
 * The roll-up and the daemon's own agenda are COMPRESSED reads once they are big (BREACH audit: docs/relay-protocol.md §14),
 * through the real dispatcher, the manifest's own descriptors and the real handlers: 8 KiB or more leaves as gzip, a small
 * answer and a caller that did not ask leave plain, and an input card in either carries the list's fixed words and none of
 * its target's (a secret's name, its length, where it came from), in its edit history too.
 */
import { expect, test } from 'bun:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  AskBoardSnapshotSchema,
  AskItemSchema,
  type AsksApi,
  INPUT_LIST_SUBJECT,
  INPUT_LIST_WHY,
} from '@ferretry/core-asks/contract';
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
import { DAEMON_AGENDA_ID } from '../../../contract/index.ts';
import { MachineAgendaView } from '../../../daemon/lib/machine-agenda.ts';
import { AgendaRollup } from '../../../daemon/lib/rollup.ts';
import { agendaRoutes, type AgendaRouteParts } from '../../../daemon/routes.ts';
import manifest from '../../../manifest.ts';

const AT = '2026-11-07T12:00:00.000Z';
const SECRET_NAME = 'PROD_DB_PASSWORD';
const PASTE_WORDS = `Allow pasting sealed:vercel (40 characters from /home/owner/.env) into the secret ${SECRET_NAME}, replacing its value. You type nothing.`;
const REQUEST = 'b'.repeat(32);
const OPEN = 'GET /v1/agenda/open';
const MACHINE = 'GET /v1/machine/agenda';

const ordinary = (id: string, context = 'The work waits on this answer. '.repeat(40)) =>
  AskItemSchema.parse({
    id,
    subject: `Choose a colour ${id}`,
    why: 'Ready',
    howToResolve: 'Pick one',
    context,
    source: 'question',
    sourceRef: null,
    raisedBy: 'daemon',
    raisedBySession: null,
    raisedByName: null,
    waitingSince: AT,
    answers: [{ direction: 'right', label: 'Done', does: 'done' }],
  });
const pasteCard = (id: string) =>
  AskItemSchema.parse({
    id,
    subject: 'Reworded paste',
    why: 'Reworded reason',
    // The owner reworded the open card: the words it was raised with sit in its edit history.
    revisions: [
      { at: AT, by: 'human', changed: ['subject', 'why'], previous: { subject: PASTE_WORDS, why: PASTE_WORDS } },
    ],
    howToResolve: 'Open the input and allow it.',
    context: 'The agent says: please paste it',
    source: 'question',
    sourceRef: REQUEST,
    raisedBy: 'daemon',
    raisedBySession: null,
    raisedByName: null,
    waitingSince: AT,
    kind: 'input',
    input: { requestId: REQUEST },
  });
const board = (sessionId: string, items: ReturnType<typeof ordinary>[]) =>
  AskBoardSnapshotSchema.parse({
    v: 1,
    sessionId,
    items,
    resolved: [],
    count: items.length,
    parseErrors: 0,
    updatedAt: AT,
  });

function world(boards: ReturnType<typeof board>[]) {
  const asks = {
    snapshots: async (query?: { ferret?: string }) =>
      query?.ferret === undefined ? boards : boards.filter(each => each.sessionId === query.ferret),
    ownerAction: async () => boards[0],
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
      compressor: { gzip: async text => new Uint8Array(gzipSync(text)) },
    },
    { routes, sockets: [], memberRoutes: [] },
  );
  return async (path: string, encoding: string | null = 'gzip'): Promise<ApiResponse> => {
    const request: ApiRequest = {
      method: 'GET',
      path,
      query: new Map(),
      headers: headersFrom(encoding === null ? {} : { 'accept-encoding': encoding }),
      arrival: testArrival(owner()),
      text: async () => '',
    };
    return await dispatcher.dispatch(request);
  };
}

const plainOf = (response: ApiResponse): string =>
  response.gzip === undefined ? response.body : gunzipSync(response.gzip).toString('utf8');
const many = () => Array.from({ length: 8 }, (_, index) => ordinary(`A${String(index + 1)}`));

test('the compression opt-in is declared on exactly the roll-up and the daemon agenda here', () => {
  const flagged = (manifest.actions?.routes ?? []).filter(route => route.compress === true).map(route => route.key);
  expect(flagged.sort()).toEqual([OPEN, MACHINE]);
});

for (const [key, path, boards] of [
  [OPEN, '/v1/agenda/open', [board('ferret-a', many()), board('ferret-b', [...many().slice(0, 2), pasteCard('A9')])]],
  [MACHINE, '/v1/machine/agenda', [board(DAEMON_AGENDA_ID, [...many(), pasteCard('A9')])]],
] as const) {
  test(`${key} answers 8 KiB or more as gzip of the plain answer, with no word of an input card's target`, async () => {
    const read = world([...boards]);
    const asked = await read(path);
    expect(asked.status).toBe(200);
    expect(asked.gzip).toBeDefined();
    const plain = await read(path, null);
    expect(plain.gzip).toBeUndefined();
    expect(plainOf(asked)).toBe(plain.body);
    expect(plain.body.length).toBeGreaterThan(8 * 1024);
    for (const leaked of [SECRET_NAME, '40 characters', '/home/owner/.env', 'sealed:vercel'])
      expect(plain.body).not.toContain(leaked);
    expect(plain.body).toContain(INPUT_LIST_SUBJECT);
    expect(plain.body).toContain(`"previous":{"subject":"${INPUT_LIST_SUBJECT}","why":"${INPUT_LIST_WHY}"}`);
    expect(plain.body).toContain(REQUEST);
  });

  test(`${key} leaves a small answer plain`, async () => {
    const read = world([board(key === OPEN ? 'ferret-a' : DAEMON_AGENDA_ID, [ordinary('A1', 'short')])]);
    const small = await read(path);
    expect(small.status).toBe(200);
    expect(small.body.length).toBeLessThan(8 * 1024);
    expect(small.gzip).toBeUndefined();
  });
}
