/**
 * THE WAY PAST A NO OVER EVERY DOOR (docs/bypass.md): each person-only route the shipped manifests declare, asked by a ferret's own credential
 * through the kernel's real dispatcher and the REAL `GateAdmission`. Every door says what a ferret can do about its no, and an Allow runs the
 * very call at every door that can be asked for.
 */
import { expect, test } from 'bun:test';
import {
  type ApiRequest,
  type CallContext,
  headersFrom,
  jsonResponse,
  type PluginId,
  type RouteDescriptor,
} from '@ferretry/kernel/contract';
import { bypass, runInCall, scopedLog } from '@ferretry/kernel/host';
import { OWN_PROMPT } from '../../../../kernel/host/bypass/bypass.ts';
import { DOOR_ROWS, doorOf } from '../../../../kernel/host/bypass/doors.ts';
import { turnedBack } from '../../../../kernel/host/bypass/open.ts';
import { Dispatcher } from '../../../../kernel/host/dispatch.ts';
import { SESSION_ID_HEADER } from '../../../daemon/lib/api/admission.ts';
import { NO_DEVICE_GRANTS } from '../../../contract/index.ts';
import { ADMIN, carried, declaredRoutes, FERRET_TOKEN, local, request, WARDEN, world } from './support.ts';

const declared = await declaredRoutes();
const personOnly = [...declared.values()]
  .filter(route => route.caller === 'person')
  .map(route => `${route.method} ${route.path}`);

test('every person-only door stands in the table exactly once, and the table names no other door', () => {
  expect(personOnly.filter(key => doorOf(key) === undefined)).toEqual([]);
  const keys = DOOR_ROWS.map(([key]) => key);
  expect(keys.filter((key, at) => keys.indexOf(key) !== at)).toEqual([]);
  expect(keys.filter(key => declared.get(key)?.caller !== 'person')).toEqual([]);
});

/** One path a template takes. */
const pathOf = (template: string): string => template.replace(/\*\w+/u, 'rest').replaceAll(/:\w+/gu, 'one');

/** The same path, about the calling ferret where it names one. */
const ownPath = (template: string): string => pathOf(template.replace(':ferretId', 'F12'));

/** Who started whom, and whether they are still there: F12 is the ferret that calls. */
interface Family {
  readonly leads?: Readonly<Record<string, string>>;
  readonly ended?: readonly string[];
}

const GH = 'POST /v1/git-accounts/gh/run';

function machine(family: Family = {}) {
  const w = world();
  w.enrol('phone');
  const ran: string[] = [];
  const asWho: unknown[] = [];
  let apply: Parameters<
    NonNullable<NonNullable<ReturnType<Parameters<typeof bypass>[0]['asks']>>['registerSource']>
  >[0]['apply'];
  const raised: { raiseKey: string }[] = [];
  const told: string[] = [];
  let count = 0;
  const way = bypass({
    asks: () => ({
      raise: async (_input, { raiseKey }) => `A${String(raised.push({ raiseKey }))}`,
      tell: async (_ferret, text) => {
        told.push(text);
        return 'queued' as const;
      },
      find: async () => ({ rows: [], next: null }),
      show: async () => undefined,
      registerSource: source => {
        apply = source.apply;
      },
    }),
    ferrets: () => undefined,
    dispatch: async (call, yes) => await dispatcher.dispatch(call, undefined, yes),
    binary: 'fy',
    random: () => (++count).toString(36).padStart(6, '0'),
    after: () => () => undefined,
    log: scopedLog(() => {}, 'test'),
  });
  const dispatcher: Dispatcher = new Dispatcher(
    {
      admission: () => w.gate,
      outputGuard: () => ({ stamp: () => 1, stillShowable: () => true }) as never,
      version: '5.0.0',
      bypass: way,
      turnedBack: turnedBack(
        () => ({
          leadOf: ferret => family.leads?.[ferret] as never,
          callsignOf: ferret => (ferret === 'F1' ? 'otis' : undefined),
          standingOf: ferret => (family.ended?.includes(ferret) === true ? 'ended' : 'here'),
        }),
        'fy',
      ),
    },
    {
      sockets: [],
      memberRoutes: [],
      routes: [
        {
          ...(declared.get(GH) as RouteDescriptor),
          owner: { plugin: 'git-accounts' as PluginId, title: 'Git', serving: () => ({ kind: 'serving' as const }) },
          // The gh of a pane reads a sentence, never a 403: the door itself says that a person would get past it.
          handle: async (context: CallContext) => {
            context.wouldPass?.({
              act: 'to run “gh project item-add”',
              capability: { capability: 'secrets' as never, axis: 'configure' },
              longest: 1_000,
              run: async yes => {
                asWho.push((yes as { credential?: { tokenClass?: string } }).credential?.tokenClass);
                ran.push(`yes ${await yes.request.text()}`);
                return jsonResponse({ exitCode: 0, stdout: 'added', stderr: '' });
              },
            });
            return jsonResponse({ refused: 'That row is off.' });
          },
        },
        ...[...declared.values()]
          .filter(route => route.caller === 'person')
          .map(route => ({
            ...(route as RouteDescriptor),
            idempotent: undefined as never,
            owner: { plugin: 'board' as PluginId, title: 'Board', serving: () => ({ kind: 'serving' as const }) },
            handle: async (context: CallContext) => {
              const call = context.request;
              asWho.push((context as { credential?: { tokenClass?: string } }).credential?.tokenClass);
              ran.push(`${call.method} ${call.path} ${await call.text()}`);
              return jsonResponse({ ok: true });
            },
          })),
      ],
    },
  );
  way.start();
  const asFerret = async (method: string, path: string) =>
    await dispatcher.dispatch({
      ...request({ method, path, bearer: FERRET_TOKEN, arrival: local(true) }),
      headers: headersFrom({ authorization: `Bearer ${FERRET_TOKEN}` }),
      text: async () => '{"a":1}',
    } as ApiRequest);
  const press = async (ask: string, from: Parameters<typeof request>[0] = { device: 'phone', arrival: carried() }) => {
    const presser = { ...request({ method: 'POST', path: '/v1/agendas/A1/answer', ...from }) };
    return await runInCall({ actor: 'owner-viewer', request: presser }, () =>
      apply({ ask, raiseKey: raised.at(-1)?.raiseKey, answer: { effect: 'choose', choice: 'Allow' } }),
    );
  };
  return { w, way, ran, asWho, told, raised, asFerret, press, dispatcher };
}

test('a ferret at every person-only door hears what it can do about the no, and nothing ran', async () => {
  const m = machine();
  const without: string[] = [];
  for (const key of personOnly) {
    const [method = '', template = ''] = key.split(' ');
    const door = doorOf(key);
    // A stranger's plugin answers at the catch-all, whatever its path.
    const answer = await m.asFerret(method, ownPath(template));
    // Part of the work, and its handler was read for it: the ferret goes through as itself.
    if (door?.open !== undefined && !OWN_PROMPT.has(key)) {
      expect([key, answer.status, m.asWho.splice(0), m.ran.splice(0).length]).toEqual([key, 200, ['ferret'], 1]);
      continue;
    }
    const said = JSON.parse(answer.body) as { error: string; code: string; bypass?: string };
    expect([key, answer.status, said.code]).toEqual([key, 403, 'owner_only']);
    const canAsk = (door?.kind === 'work' || door?.kind === 'asked') && !OWN_PROMPT.has(key);
    expect([key, said.bypass !== undefined]).toEqual([key, canAsk]);
    if (canAsk) expect(said.error).toContain(`fy bypass ${String(said.bypass)} --why`);
    else without.push(said.error);
  }
  expect(m.ran).toEqual([]);
  // The doors that can not be asked for say something else than the bare no.
  for (const error of without) expect(error.length).toBeGreaterThan('only a person does this'.length + 40);
});

test('Allow at every door that can be asked for runs the very call once, as the device that pressed', async () => {
  for (const key of personOnly) {
    const { kind, open } = doorOf(key) ?? {};
    if ((kind !== 'work' && kind !== 'asked') || open !== undefined) continue;
    const m = machine();
    const [method = '', template = ''] = key.split(' ');
    const path = pathOf(template);
    const { bypass: code } = JSON.parse((await m.asFerret(method, path)).body) as { bypass: string };
    await m.way.ask(
      { code, why: 'It is needed.' },
      'F12' as never,
      request({ method: 'POST', path: '/v1/bypass', bearer: FERRET_TOKEN }),
    );
    const outcome = await m.press('A1').catch((error: unknown) => (error as { code?: string }).code);
    if (outcome === 'grant_step_up_required') {
      // The app proves the passkey and sends the same press again: until then nothing ran.
      expect([key, m.ran]).toEqual([key, []]);
      continue;
    }
    if (outcome !== 'applied') {
      // A door of the privileged listener alone, or of the host's own token: its own no comes back in words.
      expect([key, outcome]).toEqual([key, { refused: expect.stringContaining('Not done: ') }]);
      expect(m.ran).toEqual([]);
      continue;
    }
    expect([key, m.ran]).toEqual([key, [`${method} ${path} ${method === 'GET' ? '' : '{"a":1}'}`]]);
    expect(m.told).toHaveLength(1);
    await m.press('A1').catch(() => undefined);
    expect([key, m.ran.length]).toEqual([key, 1]);
  }
});

test('only a door that is part of the work is open, and a helper is sent to its lead where other ferrets or a whole project are meant', async () => {
  const opened = DOOR_ROWS.filter(([, door]) => door.open !== undefined);
  expect(opened.length).toBeGreaterThan(100);
  expect(opened.filter(([, door]) => door.kind !== 'work')).toEqual([]);
  const m = machine({ leads: { F12: 'F1' } });
  const through: string[] = [];
  for (const [key, door] of opened) {
    if (OWN_PROMPT.has(key)) continue;
    const [method = '', template = ''] = key.split(' ');
    const answer = await m.asFerret(method, ownPath(template));
    // What names a ferret is about the caller itself here: that is its own to do.
    if (door.open === 'ferret' || (template.includes(':ferretId') && !template.endsWith('/pack'))) {
      expect([key, answer.status]).toEqual([key, 200]);
      through.push(key);
      continue;
    }
    expect([key, answer.status, JSON.parse(answer.body)]).toEqual([
      key,
      403,
      { error: expect.stringContaining('fy send otis "'), code: 'ask_lead' },
    ]);
  }
  expect(m.ran).toHaveLength(through.length);
});

test('a helper whose lead has ended asks the owner, like everybody', async () => {
  const m = machine({ leads: { F12: 'F1' }, ended: ['F1'] });
  const answer = await m.asFerret('POST', '/v1/projects/one/repos/scan');
  expect([answer.status, m.ran]).toEqual([403, []]);
  expect(JSON.parse(answer.body)).toMatchObject({
    error: expect.stringMatching(/yours has ended\..*fy bypass/u),
    code: 'owner_only',
  });
});

test('what names a ferret is for that ferret, its lead and the leads above; any other asks the owner', async () => {
  for (const [target, leads, status] of [
    ['F12', {}, 200],
    ['F20', { F20: 'F12' }, 200],
    ['F30', { F30: 'F20', F20: 'F12' }, 200],
    ['F40', { F40: 'F1' }, 403],
    ['F1', { F12: 'F1' }, 403],
  ] as const) {
    const m = machine({ leads });
    const answer = await m.asFerret('POST', `/v1/ferrets/${target}/pin`);
    expect([target, answer.status, m.ran.length]).toEqual([target, status, status === 200 ? 1 : 0]);
    if (status === 403) expect(answer.body).toContain('fy bypass');
  }
});

test('a ferret does not answer the question it asked itself; its lead does', async () => {
  const own = machine();
  const answer = await own.asFerret('POST', '/v1/ferrets/F12/answer');
  expect([answer.status, own.ran]).toEqual([403, []]);
  expect(answer.body).not.toContain('fy bypass');
  const lead = machine({ leads: { F20: 'F12' } });
  expect((await lead.asFerret('POST', '/v1/ferrets/F20/answer')).status).toBe(200);
});

test('what decides where a whole project may push is a lead’s', () => {
  for (const key of [
    'GET /v1/projects/:id/repos',
    'POST /v1/projects/:id/repos/scan',
    'POST /v1/projects/:id/repos/extra',
    'POST /v1/projects/:id/move',
  ])
    expect([key, doorOf(key)?.open]).toEqual([key, 'lead']);
  expect(doorOf('POST /v1/browser/identities/:identity/stop')?.open).toBeUndefined();
});

test('the warden, and the machine’s own token with a ferret’s name beside it, stay outside', async () => {
  const m = machine();
  const key = DOOR_ROWS.find(([, door]) => door.open === 'ferret')?.[0] ?? '';
  const [method = '', template = ''] = key.split(' ');
  for (const bearer of [WARDEN, ADMIN]) {
    const answer = await m.dispatcher.dispatch(
      request({
        method,
        path: pathOf(template),
        bearer,
        arrival: local(true),
        headers: bearer === ADMIN ? { [SESSION_ID_HEADER]: 'F12' } : {},
      }),
    );
    expect([bearer === ADMIN, answer.status]).toEqual([bearer === ADMIN, 403]);
  }
  expect(m.ran).toEqual([]);
});

/** A command of the pane's `gh` that was refused with a sentence, and is asked for. */
async function askedGh() {
  const m = machine();
  const answer = await m.asFerret('POST', '/v1/git-accounts/gh/run');
  const { refused } = JSON.parse(answer.body) as { refused: string };
  const code = /fy bypass ([a-z0-9]{6}) --why/u.exec(refused)?.[1];
  const own = request({ method: 'POST', path: '/v1/bypass', bearer: FERRET_TOKEN });
  await m.way.ask({ code, why: 'It is needed.' }, 'F12' as never, own);
  return { ...m, status: answer.status, refused };
}

test('a no that is a plain answer carries the line too, and Allow runs once what the door gave, as the device that pressed', async () => {
  const m = await askedGh();
  expect([m.status, m.refused.startsWith('That row is off. To ask the owner')]).toEqual([200, true]);
  expect(m.ran).toEqual([]);
  expect(await m.press('A1')).toBe('applied');
  await m.press('A1').catch(() => undefined);
  expect([m.ran, m.asWho]).toEqual([['yes {"a":1}'], ['device']]);
});

test('a device that may only use ferrets, or may use Git accounts but not set them up, lets nothing through', async () => {
  const all = { use: true, configure: true };
  const use = { use: true, configure: false };
  for (const grants of [{ fleet: use }, { fleet: all, secrets: use }]) {
    const m = await askedGh();
    m.w.enrol('small', { ...NO_DEVICE_GRANTS, ...grants });
    expect(await m.press('A1', { device: 'small', arrival: carried() })).toEqual({
      refused: expect.stringContaining('Not done: '),
    });
    expect(m.ran).toEqual([]);
  }
});

test('a locked device is asked to unlock, and the same press goes on after it', async () => {
  const m = await askedGh();
  m.w.enrol('locked', undefined, false);
  const from = { device: 'locked', arrival: carried() };
  const first = await m.press('A1', from).catch((error: unknown) => (error as { code?: string }).code);
  expect([first, m.ran]).toEqual(['unlock_required', []]);
  m.w.enrol('locked');
  expect([await m.press('A1', from), m.ran]).toEqual(['applied', ['yes {"a":1}']]);
});

test('no ferret and no warden gives the yes, whatever door their call came through', async () => {
  for (const bearer of [FERRET_TOKEN, WARDEN]) {
    const m = await askedGh();
    expect(await m.press('A1', { bearer, arrival: local(true) })).toEqual({
      refused: expect.stringContaining('Not done: '),
    });
    expect(m.ran).toEqual([]);
  }
});

test('a person at the same address gets the door itself, not the yes', async () => {
  const m = await askedGh();
  const call = request({ method: 'POST', path: '/v1/git-accounts/gh/run', device: 'phone', arrival: carried() });
  expect(JSON.parse((await m.dispatcher.dispatch(call)).body)).toEqual({ refused: 'That row is off.' });
  expect(m.ran).toEqual([]);
});

test('a person who is refused gets the bare no: the line is for ferrets', async () => {
  const m = machine();
  const answer = await m.dispatcher.dispatch(request({ method: 'POST', path: '/v1/projects', arrival: carried() }));
  expect(answer.body).not.toContain('bypass');
});
