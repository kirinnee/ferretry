/**
 * The roll-up and the daemon's own agenda are COMPRESSED reads once they are big (BREACH audit: docs/relay-protocol.md §14),
 * through the real dispatcher, the manifest's own descriptors and the real handlers: 8 KiB or more leaves as gzip, a small
 * answer and a caller that did not ask leave plain, and an input card in either carries the list's fixed words and none of
 * its target's (a secret's name, its length, where it came from). (v2 keeps no edit history, so none rides in a list.)
 */
import { expect, test } from 'bun:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { INPUT_LIST_SUBJECT, INPUT_LIST_WHY } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { type ApiRequest, type ApiResponse, type PluginId, headersFrom } from '@ferretry/kernel/contract';
import { Dispatcher, type MountedRoute } from '@ferretry/kernel/host';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { MachineAgendaView } from '../../../daemon/lib/machine-agenda.ts';
import { AgendaRollup } from '../../../daemon/lib/rollup.ts';
import { agendaRoutes, type AgendaRouteParts } from '../../../daemon/routes.ts';
import manifest from '../../../manifest.ts';

const AT = '2026-11-07T12:00:00.000Z';
const SECRET_NAME = 'PROD_DB_PASSWORD';
const PASTE_WORDS = `Allow pasting sealed:vercel (40 characters from /home/owner/.env) into the secret ${SECRET_NAME}, replacing its value. You type nothing.`;
const OPEN = 'GET /v1/agenda/open';
const MACHINE = 'GET /v1/machine/agenda';
const CONTEXT = 'The work waits on this answer. '.repeat(40);

let sequence = 0;
const key = (): { requestId: never; raiseKey: string } => {
  sequence += 1;
  return { requestId: `compress:${String(sequence)}` as never, raiseKey: `test:compress:${String(sequence)}` };
};

/** One ordinary ask: on a ferret's board (a ferret's own raise) or the machine's (the daemon's), with a long context. */
const ordinary = async (store: StubAsksV2Store, ferret: string | undefined, n: number) =>
  ferret === undefined
    ? await store
        .view('daemon')
        .raise(
          { kind: 'yesno', title: `Choose a colour ${String(n)}`, why: 'Ready', context: CONTEXT, raisedBy: 'daemon' },
          key(),
        )
    : await store.view(ferret).raise(
        {
          kind: 'yesno',
          title: `Choose a colour ${String(n)}`,
          why: 'Ready',
          context: CONTEXT,
          raisedBy: 'agent',
          from: ferret,
          about: { kind: 'ferret', ref: ferret },
        },
        key(),
      );

/** An input ask whose own words name the secret a paste replaces, how long it is and where it came from. */
const pasteCard = async (store: StubAsksV2Store, ferret: string | undefined) =>
  ferret === undefined
    ? await store.view('daemon').raise(
        {
          kind: 'input',
          title: PASTE_WORDS,
          why: PASTE_WORDS,
          context: 'The agent says: please paste it',
          raisedBy: 'daemon',
        },
        key(),
      )
    : await store.view(ferret).raise(
        {
          kind: 'input',
          title: PASTE_WORDS,
          why: PASTE_WORDS,
          context: 'The agent says: please paste it',
          raisedBy: 'agent',
          from: ferret,
          about: { kind: 'ferret', ref: ferret },
        },
        key(),
      );

/** Eight ordinary asks, then a paste card, on one board (a ferret's, or the machine's when `ferret` is undefined). */
async function fill(store: StubAsksV2Store, ferret: string | undefined, count = 8) {
  for (let n = 1; n <= count; n += 1) await ordinary(store, ferret, n);
  await pasteCard(store, ferret);
}

function world(store: StubAsksV2Store) {
  const asks = store.view('agenda');
  const handlers = agendaRoutes({
    rollup: new AgendaRollup(asks),
    machine: new MachineAgendaView(asks, () => AT),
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
test('the compression opt-in is declared on exactly the roll-up and the daemon agenda here', () => {
  const flagged = (manifest.actions?.routes ?? []).filter(route => route.compress === true).map(route => route.key);
  expect(flagged.sort()).toEqual([OPEN, MACHINE]);
});

for (const [key, path, ferrets] of [
  [OPEN, '/v1/agenda/open', ['ferret-a', 'ferret-b']],
  [MACHINE, '/v1/machine/agenda', [undefined]],
] as const) {
  test(`${key} answers 8 KiB or more as gzip of the plain answer, with no word of an input card's target`, async () => {
    const store = new StubAsksV2Store();
    // The input card's words are what an answer must never hold: no part of Ferretry raises them.
    store.anyWords = true;
    // A paste card on every board among many asks: 19 a ferret (the roll-up carries 20 a ferret), 8 long ones on the machine's.
    for (const ferret of ferrets) await fill(store, ferret, ferret === undefined ? 8 : 19);
    const read = world(store);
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
    expect(plain.body).toContain(INPUT_LIST_WHY);
  });

  test(`${key} leaves a small answer plain`, async () => {
    const store = new StubAsksV2Store();
    // The input card's words are what an answer must never hold: no part of Ferretry raises them.
    store.anyWords = true;
    await ordinary(store, ferrets[0], 1);
    const read = world(store);
    const small = await read(path);
    expect(small.status).toBe(200);
    expect(small.body.length).toBeLessThan(8 * 1024);
    expect(small.gzip).toBeUndefined();
  });
}
