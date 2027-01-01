/**
 * The way past a no (docs/bypass.md) against the REAL Asks daemon (a real asks.sqlite) and the kernel's real dispatcher: a ferret is refused, asks,
 * the owner's Allow on their device runs that very call once, and it is one Request like every other.
 */
import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import {
  type Admission,
  ApiError,
  type ApiRequest,
  errorResponse,
  type FerretId,
  headersFrom,
  jsonResponse,
  type PluginId,
  queryFrom,
} from '@ferretry/kernel/contract';
import { runInCall, scopedLog } from '@ferretry/kernel/host';
import type { Needer } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { Dispatcher } from '../../../../kernel/host/dispatch.ts';
import { BYPASS_KEY_PREFIX, carriesPrinted } from '../../../../kernel/contract/bypass.ts';
import { bypass, type Bypass } from '../../../../kernel/host/bypass/bypass.ts';
import { type AskFull, AsksPortV2 } from '../../../contract/v2/index.ts';
import { checkNoticeWords } from '../../../contract/testing/v2.ts';
import { ANSWER_IN_APP, BYPASS_QUESTION_KEY } from '../../../contract/v2/right-questions.ts';
import asks from '../../../daemon/index.ts';
import { asksHalf } from '../../support/daemon/asks-half.ts';

const kernel: Needer = { id: 'kernel', permissions: {}, ownedSecretReferences: () => new Set() };
const FERRET = 'f-1' as FerretId;

/** Who calls stands in a header: the owner's phone, the machine's own token, or the ferret. */
const admission: Admission = {
  admit: ({ request, descriptor }: { request: ApiRequest; descriptor: { caller?: string } }) => {
    const who = request.headers.get('x-who') ?? 'phone';
    if (who === 'ferret' && descriptor.caller === 'person')
      return { outcome: 'refused', response: errorResponse(403, 'only a person archives a project', 'owner_only') };
    const credential =
      who === 'ferret'
        ? { kind: 'authenticated', tokenClass: 'ferret', ferret: FERRET }
        : who === 'phone'
          ? { kind: 'authenticated', tokenClass: 'device', principal: { holder: 'phone' } }
          : { kind: 'authenticated', tokenClass: 'admin' };
    const actor = who === 'ferret' ? 'ferret' : who === 'phone' ? 'device:phone' : 'admin-cli';
    return { outcome: 'admitted', standing: { actor, credential } as never, actor: 'owner-tools' };
  },
  readmit: () => true,
  inventory: (_request: unknown, entries: unknown) => entries,
} as unknown as Admission;

const callOf = (path: string, body: unknown, who: string): ApiRequest =>
  ({
    method: 'POST',
    path,
    query: queryFrom([]),
    headers: headersFrom({ 'x-who': who, 'content-type': 'application/json' }),
    arrival: { kind: 'local', privileged: true },
    text: async () => JSON.stringify(body),
  }) as unknown as ApiRequest;

let host: TestHost;
let way: Bypass;
let table: Dispatcher;
const ran: string[] = [];
const told: string[] = [];
const toldAs: string[] = [];
/** The port is the real one; only what a ferret is told is kept here. */
const tell = async (_ferret: string, text: string, sendId: string) => {
  told.push(text);
  toldAs.push(sendId);
  return 'queued';
};
/** What the merge answers the person who let it through. */
let merged: object = {};
/** Whether the device's passkey stood a moment ago. */
let proved = true;
/** Whether the door answers with the end of a program, as the one of `gh` does. */
let prints = false;
beforeAll(async () => {
  host = await testHost({ plugins: [asks], gate: admission, fakes: { gate: new FakeGate() }, everyDirectory: true });
  const view = host.provided(AsksPortV2, kernel);
  // The store opens on real time while this clock is driven: one read first, so the raiser's own calls do not time out.
  await view.find({ state: ['open'], limit: 1 });
  let count = 0;
  way = bypass({
    asks: () =>
      new Proxy(view, {
        get: (port, name) => {
          if (name === 'tell') return tell;
          const member: unknown = Reflect.get(port, name);
          return typeof member === 'function' ? member.bind(port) : member;
        },
      }) as never,
    ferrets: () => ({ callsignOf: () => 'wren', standingOf: () => 'here' as const }),
    dispatch: async (request, yes) => await table.dispatch(request, undefined, yes),
    binary: 'fy',
    random: () => `abc${String(++count).padStart(3, '0')}`,
    // The press waits a moment, never for ever: a call that needs the agenda itself goes on after it.
    after: (_ms, fn) => {
      const timer = setTimeout(fn, 400);
      timer.unref();
      return () => clearTimeout(timer);
    },
    log: scopedLog(() => {}, 'test'),
  });
  table = new Dispatcher(
    { admission: () => admission, outputGuard: () => undefined, version: '5.0.0', bypass: way },
    {
      sockets: [],
      memberRoutes: [],
      routes: [
        {
          method: 'POST',
          path: '/v1/projects/:id/archive',
          minimum: 'operator',
          caller: 'person',
          audit: { skip: 'test' },
          guard: { none: 'test' },
          owner: { plugin: 'projects' as PluginId, title: 'Projects', serving: () => ({ kind: 'serving' as const }) },
          handle: async ({ request }) => {
            if (!proved)
              throw new ApiError(403, 'Confirm with your passkey.', 'grant_step_up_required', undefined, {
                demand: { capability: 'fleet', axis: 'configure' },
              });
            if (request.path.includes('/agenda-')) {
              // An act of the agenda itself, sent while the agenda still takes the answer.
              await view.raise(
                {
                  kind: 'notice',
                  title: 'A note',
                  why: 'Made by the call.',
                  urgency: 1,
                  about: { kind: 'machine' },
                  raisedBy: 'daemon',
                },
                { requestId: 'note-of-the-call' as never },
              );
            }
            ran.push(`${request.path} ${await request.text()} ${String(request.headers.get('x-who'))}`);
            return jsonResponse(prints ? { exitCode: 0, stdout: 'FIXTURE print', stderr: '' } : { ok: true });
          },
        },
        {
          method: 'POST',
          path: '/v1/git-accounts/gh/run',
          minimum: 'operator',
          caller: 'any',
          audit: { skip: 'test' },
          guard: { none: 'test' },
          owner: { plugin: 'git-accounts' as PluginId, title: 'Git accounts', serving: () => ({ kind: 'serving' }) },
          // A door that answers `{refused}`, and says what a person's own run would do.
          handle: async ({ wouldPass }) => {
            wouldPass?.({
              act: 'to merge pull request 3 of acme/app',
              capability: { capability: 'secrets' as never, axis: 'configure' },
              longest: 1_000,
              run: async () => jsonResponse(merged),
            });
            return jsonResponse({ refused: 'This project never lets ferrets merge.' });
          },
        },
      ],
    },
  );
  way.start();
  await Bun.sleep(50);
});
afterAll(async () => await host.stop());

const open = async () =>
  (await host.provided(AsksPortV2, kernel).find({ keyPrefix: BYPASS_KEY_PREFIX, state: ['open'], limit: 10 })).rows;

/** Refused and asked for: the id of its Request. */
async function card(project: string): Promise<string> {
  const refused = JSON.parse(
    (await table.dispatch(callOf(`/v1/projects/${project}/archive`, { keep: true }, 'ferret'))).body,
  ) as { bypass: string };
  await way.ask({ code: refused.bypass, why: 'The project is finished.' }, FERRET, callOf('/v1/bypass', {}, 'ferret'));
  // A row of a list carries no raise key; the ask read whole does.
  const asks = host.provided(AsksPortV2, kernel);
  for (const { id } of await open()) {
    const full = (await asks.show(id)) as AskFull | undefined;
    if (full?.raiseKey?.endsWith(refused.bypass) !== true) continue;
    checkNoticeWords({ title: full.title, why: full.why });
    return String(id);
  }
  throw new Error('the card was not raised');
}

async function answer(id: string, choice: string, who = 'phone', note?: string, own?: string) {
  const version = (await host.provided(AsksPortV2, kernel).show(id as never))?.version;
  const presser = callOf(`/v1/ferrets/${FERRET}/agenda`, {}, who);
  const response = await runInCall({ actor: 'owner-viewer', request: presser }, () =>
    host.request('POST', `/v1/ferrets/${FERRET}/agenda`, {
      body: {
        action: 'resolve',
        id,
        askVersion: version,
        ...(note === undefined ? {} : { note }),
        response: own === undefined ? { kind: 'multiple-choice', choice } : { kind: 'other', answer: own },
      },
      headers: { 'x-who': who, 'x-fy-request-id': `press-${id}-${crypto.randomUUID()}` },
    }),
  );
  return { status: response.status, body: JSON.parse(response.body as string) as Record<string, unknown> };
}

test('Allow on the phone runs the refused call once; the Request is gone, a second press finds it closed', async () => {
  const id = await card('alpha');
  const { rows } = await host.provided(AsksPortV2, kernel).find({ requests: 'only', limit: 50 });
  expect(rows.find(row => String(row.id) === id)).toMatchObject({ request: 'own', type: 'choice', raiser: 'kernel' });
  // The machine's own token is not enough for a yes: everything that runs on the machine can hold it.
  const byToken = await answer(id, 'Allow', 'host');
  expect(byToken.body.error).toBe(ANSWER_IN_APP);
  expect(ran).toEqual([]);

  expect((await answer(id, 'Allow', 'phone', 'thanks')).status).toBe(200);
  expect(ran).toEqual(['/v1/projects/alpha/archive {"keep":true} phone']);
  expect(await open()).toEqual([]);
  expect((await answer(id, 'Allow')).status).not.toBe(200);
  expect(ran).toHaveLength(1);
});

test('a door that asks the passkey: the first press gets its question and nothing ran, the press after it runs the call once', async () => {
  ran.length = 0;
  const id = await card('gamma');
  proved = false;
  const first = await answer(id, 'Allow');
  expect(first).toMatchObject({
    status: 403,
    body: { code: 'grant_step_up_required', demand: { capability: 'fleet', axis: 'configure' } },
  });
  expect(ran).toEqual([]);
  expect(await open()).toHaveLength(1);
  proved = true;
  expect((await answer(id, 'Allow')).status).toBe(200);
  expect(ran).toHaveLength(1);
  expect(await open()).toEqual([]);
});

test('what a command printed is known by the id Mailbox really gets: the one the kernel gives, as the real Asks writes it out', async () => {
  // The kernel's own ids: one letter with a print in it, one with a plain answer.
  toldAs.length = 0;
  prints = true;
  expect((await answer(await card('printed'), 'Allow')).status).toBe(200);
  prints = false;
  expect((await answer(await card('plain'), 'Allow')).status).toBe(200);
  expect(toldAs).toHaveLength(2);
  const half = await asksHalf();
  try {
    for (const id of toldAs) await half.asksV2For('kernel').tell?.(FERRET, 'FIXTURE words', id);
    await half.stop();
    const db = new Database(half.databasePath(), { readonly: true });
    try {
      const sent = db.query('SELECT effect_id FROM outbox ORDER BY rowid').all() as { effect_id: string }[];
      // A second try of a letter that failed goes under `~2`: it is the same letter.
      expect(sent.map(row => [carriesPrinted(row.effect_id), carriesPrinted(`${row.effect_id}~2`)])).toEqual([
        [true, true],
        [false, false],
      ]);
    } finally {
      db.close();
    }
  } finally {
    await half.close();
  }
});

test('No runs nothing', async () => {
  ran.length = 0;
  const id = await card('beta');
  expect((await answer(id, 'No')).status).toBe(200);
  expect(ran).toEqual([]);
  expect(await open()).toEqual([]);
});

test('a call of the agenda itself ends by itself, and is done once', async () => {
  ran.length = 0;
  const id = await card('agenda-note');
  expect(await answer(id, 'Allow')).toMatchObject({ status: 200 });
  for (let tries = 0; tries < 50 && ran.length === 0; tries += 1) await Bun.sleep(100);
  expect(ran).toHaveLength(1);
  expect(await open()).toEqual([]);
});

test('an answer in their own words runs nothing, is told as what it is, and closes the card', async () => {
  ran.length = 0;
  told.length = 0;
  const id = await card('delta');
  expect((await answer(id, '', 'phone', undefined, 'yes, but stop otis first')).status).toBe(200);
  expect(ran).toEqual([]);
  expect(await open()).toEqual([]);
  expect(told.at(-1)).toContain('in their own words, so nothing was run yet. Their words: “yes, but stop otis first”');
});

test('a merge that moved on closes its Request by itself, with the reason; one that GitHub did not answer stays and can be pressed again', async () => {
  const asks = host.provided(AsksPortV2, kernel);
  const { refused } = JSON.parse(
    (await table.dispatch(callOf('/v1/git-accounts/gh/run', { argv: ['pr', 'merge', '3'] }, 'ferret'))).body,
  ) as { refused: string };
  const code = /fy bypass ([a-z0-9]{6})/u.exec(refused)?.[1];
  await way.ask({ code, why: 'It is green.' }, FERRET, callOf('/v1/bypass', {}, 'ferret'));
  const id = String((await open())[0]?.id);
  merged = { refused: 'GitHub could not be read just now, so it was not merged. Try again.' };
  expect(JSON.stringify((await answer(id, 'Allow')).body)).toContain('GitHub could not be read');
  // Longer than a look: it still waits.
  await Bun.sleep(1_000);
  expect((await open()).map(row => String(row.id))).toEqual([id]);
  const moved = 'It was at 1234567 and is at 89abcde now, so nothing was merged.';
  merged = { refused: moved, gone: true };
  expect(JSON.stringify((await answer(id, 'Allow')).body)).toContain('nothing was merged');
  await Bun.sleep(1_000);
  expect(await open()).toEqual([]);
  expect(await asks.show(id as never)).toMatchObject({ closeReason: 'source-gone' });
  const { rows } = await asks.child(id as never, 'messages');
  expect(rows.at(-1)?.text).toBe(moved);
});

test('the key a Request is raised under is the key its yes is guarded by', () => {
  expect(BYPASS_QUESTION_KEY).toBe(BYPASS_KEY_PREFIX);
});
