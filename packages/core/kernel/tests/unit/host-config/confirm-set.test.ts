import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import type {
  Admission,
  ConfigAccessJudgement,
  ConfigAccessVerdict,
  ConfigSetActRequest,
} from '../../../contract/bound.ts';
import { defineConfig } from '../../../contract/index.ts';
import { type ApiRequest, errorResponse, headersFrom, jsonResponse, queryFrom } from '../../../contract/http.ts';
import { CONFIRM_SET_MAX, confirmSetSubject } from '../../../host/config/confirm-set.ts';
import { configRoutes } from '../../../host/config/routes.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { localArrival } from '../../../host/listener.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { captureLog, HOME, loginsDef, manualClock, TEST_ETAG_KEY, updatesDef } from './support.ts';

const UPDATES = `${HOME}/config/updates.yaml`;
const GATE = `${HOME}/config/gate.yaml`;
/** A stand-in for the file that holds what always asks: the kernel only knows its NAME. */
const gateDef = defineConfig({
  file: 'gate.yaml',
  schema: z.strictObject({ limit: z.number().int().default(10) }),
  axis: 'configure',
  loosens: (before, after) => (after.limit > (before?.limit ?? 10) ? ['raises the limit'] : []),
});
const LOGIN = `${HOME}/config/logins/a.yaml`;

type SetAnswer = 'open' | 'demand' | 'absent' | 'throws';

/** The set routes over the real config writer; Gate's answers are functions of the question, and every act it opens is counted. */
function world(options: { readonly act?: SetAnswer; readonly refuse?: readonly string[] } = {}) {
  const fs = createMemoryHostFs();
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    etagKey: TEST_ETAG_KEY,
    defs: [
      { plugin: 'updates', def: updatesDef },
      { plugin: 'logins', def: loginsDef },
      { plugin: 'gate', def: gateDef },
    ],
  });
  const asked: ConfigAccessJudgement[] = [];
  const opened: ConfigSetActRequest[] = [];
  const ended = { count: 0 };
  const gate = {
    judgeConfigAccess: (input: ConfigAccessJudgement): ConfigAccessVerdict =>
      options.refuse?.includes(input.path) === true && input.act !== 'read'
        ? { allowed: false, response: errorResponse(403, 'this device may not change that file', 'forbidden') }
        : { allowed: true },
    openConfigSetAct: (input: ConfigSetActRequest) => {
      opened.push(input);
      if (options.act === 'throws') throw new Error('gate is down');
      if (options.act === 'demand')
        return {
          allowed: false as const,
          response: jsonResponse(
            { code: 'grant_step_up_required', demand: { act: 'loosen-config', subject: input.subject } },
            403,
          ),
        };
      return {
        allowed: true as const,
        end: () => {
          ended.count += 1;
        },
      };
    },
  } as unknown as Admission;
  const handlers = configRoutes({
    writer: () => files.writer(),
    admission: () => (options.act === 'absent' ? undefined : gate),
    home: HOME,
    binary: 'fy',
  });
  const spy = gate.judgeConfigAccess;
  gate.judgeConfigAccess = (input: ConfigAccessJudgement) => {
    asked.push(input);
    return spy?.(input) ?? { allowed: true };
  };
  return { asked, opened, ended, files, fs, handlers };
}

const request = (path: string, body?: unknown): ApiRequest => ({
  method: 'POST',
  path,
  query: queryFrom([]),
  headers: headersFrom({}),
  arrival: localArrival(true),
  text: async () => JSON.stringify(body),
});
const call = (r: ApiRequest) => ({ request: r, params: new Map<string, string>() }) as never;
const json = (response: { body: string }) => JSON.parse(response.body) as Record<string, unknown>;

/** Two held edits: a raised limit in `updates.yaml` and a removed budget in `logins/a.yaml`. */
async function twoHeld(w: ReturnType<typeof world>): Promise<{ updates: string; login: string }> {
  await w.files.reload();
  await w.files.write('updates', updatesDef, undefined, 'limit: 5\n');
  await w.files.write('logins', loginsDef, 'a', 'budget: 5\n');
  w.fs.seed(UPDATES, 'limit: 50\n');
  w.fs.seed(LOGIN, 'model: x\n');
  await w.files.reload();
  const held = w.files.held();
  const etagOf = (path: string): string => {
    const found = held.find(item => item.path === path);
    if (found === undefined) throw new Error(`expected ${path} to be held`);
    return found.etag;
  };
  return { updates: etagOf('updates.yaml'), login: etagOf('logins/a.yaml') };
}

const confirmSet = (w: ReturnType<typeof world>, items: readonly { path: string; etag: string }[]) =>
  w.handlers['POST /v1/config/confirm-set'](call(request('/v1/config/confirm-set', { items })));

describe('POST /v1/config/confirm-set: one touch for the list the page drew', () => {
  test('two held files are confirmed by ONE act whose subject is the list, a login before the file that follows', async () => {
    const w = world();
    const etags = await twoHeld(w);
    const items = [
      { path: 'updates.yaml', etag: etags.updates },
      { path: 'logins/a.yaml', etag: etags.login },
    ];
    const response = await confirmSet(w, items);
    expect(json(response)).toEqual({
      results: [
        { path: 'updates.yaml', outcome: 'confirmed' },
        { path: 'logins/a.yaml', outcome: 'confirmed' },
      ],
      confirmed: ['updates.yaml', 'logins/a.yaml'],
      count: 2,
    });
    expect(w.opened).toHaveLength(1);
    expect(w.opened[0]?.subject).toBe(confirmSetSubject(items));
    expect(w.ended.count).toBe(1);
    expect(w.files.held()).toHaveLength(0);
    const confirms = w.asked.filter(input => input.act === 'confirm').map(input => input.path);
    expect(confirms).toEqual(['logins/a.yaml', 'updates.yaml']);
  });

  test('gate.yaml is never confirmed by a list: alone it opens no act, and with another file it stays held while the other is confirmed (owner order, point 170)', async () => {
    const w = world();
    const etags = await twoHeld(w);
    await w.files.write('gate', gateDef, undefined, 'limit: 5\n');
    w.fs.seed(GATE, 'limit: 50\n');
    await w.files.reload();
    const gateEtag = w.files.held().find(item => item.path === 'gate.yaml')?.etag ?? '';
    expect(gateEtag).not.toBe('');
    // a list of ONE: nothing left, no act, no touch
    const alone = await confirmSet(w, [{ path: 'gate.yaml', etag: gateEtag }]);
    expect(json(alone).results).toEqual([{ path: 'gate.yaml', outcome: 'alone' }]);
    expect(w.opened).toHaveLength(0);
    // with a second file: the other is confirmed, gate.yaml stays held
    const both = await confirmSet(w, [
      { path: 'gate.yaml', etag: gateEtag },
      { path: 'updates.yaml', etag: etags.updates },
    ]);
    expect(json(both).results).toEqual([
      { path: 'gate.yaml', outcome: 'alone' },
      { path: 'updates.yaml', outcome: 'confirmed' },
    ]);
    expect(w.files.held().map(item => item.path)).toContain('gate.yaml');
    expect(w.files.held().map(item => item.path)).not.toContain('updates.yaml');
    // and gate.yaml was never put to the judge as a confirm inside the act
    expect(w.asked.filter(input => input.act === 'confirm' && input.path === 'gate.yaml')).toHaveLength(0);
  });

  test('one file that moved after the page was drawn is `changed` and stays held; the others are confirmed', async () => {
    const w = world();
    const etags = await twoHeld(w);
    const response = await confirmSet(w, [
      { path: 'updates.yaml', etag: `${etags.updates}x` },
      { path: 'logins/a.yaml', etag: etags.login },
    ]);
    expect(json(response).results).toEqual([
      { path: 'updates.yaml', outcome: 'changed' },
      { path: 'logins/a.yaml', outcome: 'confirmed' },
    ]);
    expect(w.files.held().map(item => item.path)).toEqual(['updates.yaml']);
    expect(w.opened).toHaveLength(1);
  });

  test('a device that may not change one file has that one refused and the others confirmed', async () => {
    const w = world({ refuse: ['updates.yaml'] });
    const etags = await twoHeld(w);
    const response = await confirmSet(w, [
      { path: 'updates.yaml', etag: etags.updates },
      { path: 'logins/a.yaml', etag: etags.login },
    ]);
    expect(json(response).results).toEqual([
      { path: 'updates.yaml', outcome: 'refused' },
      { path: 'logins/a.yaml', outcome: 'confirmed' },
    ]);
    expect(w.files.held().map(item => item.path)).toEqual(['updates.yaml']);
  });

  test('nothing left to confirm asks no touch and spends none', async () => {
    const w = world();
    const etags = await twoHeld(w);
    const response = await confirmSet(w, [
      { path: 'updates.yaml', etag: `${etags.updates}x` },
      { path: 'logins/a.yaml', etag: `${etags.login}x` },
    ]);
    expect(json(response).confirmed).toEqual([]);
    expect(w.opened).toHaveLength(0);
    expect(w.files.held()).toHaveLength(2);
  });

  test('a device with no proof for THIS list is answered with the demand naming the list, and nothing is confirmed', async () => {
    const w = world({ act: 'demand' });
    const etags = await twoHeld(w);
    const items = [
      { path: 'updates.yaml', etag: etags.updates },
      { path: 'logins/a.yaml', etag: etags.login },
    ];
    const response = await confirmSet(w, items);
    expect(response.status).toBe(403);
    expect(json(response)).toMatchObject({ demand: { act: 'loosen-config', subject: confirmSetSubject(items) } });
    expect(w.files.held()).toHaveLength(2);
    expect(w.ended.count).toBe(0);
  });

  test('an Admission that is absent confirms nothing, and one whose act throws refuses the call', async () => {
    const absent = world({ act: 'absent' });
    const absentEtags = await twoHeld(absent);
    const none = await confirmSet(absent, [{ path: 'updates.yaml', etag: absentEtags.updates }]);
    expect(json(none).results).toEqual([{ path: 'updates.yaml', outcome: 'refused' }]);
    expect(absent.files.held()).toHaveLength(2);
    const throws = world({ act: 'throws' });
    const throwsEtags = await twoHeld(throws);
    const response = await confirmSet(throws, [{ path: 'updates.yaml', etag: throwsEtags.updates }]);
    expect(response.status).toBe(403);
    expect(throws.files.held()).toHaveLength(2);
  });

  test('the subject is the list: the same list in another order is the same, one letter changed is another', () => {
    const a = { path: 'updates.yaml', etag: 'aaaa' };
    const b = { path: 'logins/a.yaml', etag: 'bbbb' };
    expect(confirmSetSubject([a, b])).toBe(confirmSetSubject([b, a]));
    expect(confirmSetSubject([a, b])).not.toBe(confirmSetSubject([a, { ...b, etag: 'bbbc' }]));
    expect(confirmSetSubject([a])).not.toBe(confirmSetSubject([a, b]));
    expect(confirmSetSubject([a])).toMatch(/^confirm-set:v1:[0-9a-f]{64}$/u);
  });

  test('a list names each file once and holds at most twelve', async () => {
    const w = world();
    const etags = await twoHeld(w);
    const twice = { path: 'updates.yaml', etag: etags.updates };
    expect(await confirmSet(w, [twice, twice]).catch(error => (error as { status?: number }).status)).toBe(400);
    const many = Array.from({ length: CONFIRM_SET_MAX + 1 }, (_, n) => ({
      path: `logins/l${String(n)}.yaml`,
      etag: 'x',
    }));
    expect(await confirmSet(w, many).catch(error => (error as { status?: number }).status)).toBe(400);
    expect(await confirmSet(w, []).catch(error => (error as { status?: number }).status)).toBe(400);
  });
});

describe('POST /v1/config/discard-set: the same list dropped with no touch', () => {
  test('drops what still matches its etag, leaves what moved, and never opens an act', async () => {
    const w = world();
    const etags = await twoHeld(w);
    const response = await w.handlers['POST /v1/config/discard-set'](
      call(
        request('/v1/config/discard-set', {
          items: [
            { path: 'updates.yaml', etag: etags.updates },
            { path: 'logins/a.yaml', etag: `${etags.login}x` },
          ],
        }),
      ),
    );
    expect(json(response)).toEqual({
      results: [
        { path: 'updates.yaml', outcome: 'discarded' },
        { path: 'logins/a.yaml', outcome: 'changed' },
      ],
      discarded: ['updates.yaml'],
      count: 1,
    });
    expect(w.opened).toHaveLength(0);
    expect(w.files.held().map(item => item.path)).toEqual(['logins/a.yaml']);
  });
});
