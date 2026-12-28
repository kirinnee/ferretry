import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { AdmissionPort, type Admission } from '../../../contract/bound.ts';
import { defineEvent, definePort, defineState } from '../../../contract/define.ts';
import { jsonResponse } from '../../../contract/http.ts';
import { DoctorChecks, SESSION_CREDENTIAL_FEATURE } from '../../../contract/kernel.ts';
import { milliseconds } from '@ferretry/std';
import { HOME_PLUGINS_TEXT } from '../../../contract/home.ts';
import { bootHost, type RunningHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon, route, skeletonDaemon } from '../../../manifest/index.ts';
import { recordingAdmission, request } from '../../unit/host/fixtures.ts';

const homes: string[] = [];
const running: RunningHost[] = [];
afterEach(async () => {
  for (const host of running.splice(0)) await host.stop();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function freshHome(): Promise<string> {
  const parent = await mkdtemp(`${tmpdir()}/fy-kernel-`);
  homes.push(parent);
  return `${parent}/home`;
}

interface BoardApi {
  count(): number;
}
const BoardPort = definePort<BoardApi>('board');
const TaskMoved = defineEvent('board.card-moved', z.strictObject({ card: z.string() }));
const Tasks = defineState({
  name: 'cards',
  path: 'cards.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({ format: z.literal(1), cards: z.array(z.string()) }),
});

function plugins(admission: Admission, events: string[]) {
  const gate = definePlugin({
    id: 'gate',
    title: 'Gate',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { admission: AdmissionPort },
  });
  const board = definePlugin({
    id: 'board',
    title: 'Board',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    provides: { board: BoardPort },
    actions: {
      routes: [
        route('GET /v1/board', {
          minimum: 'authenticated',
          caller: 'any',
          audit: { skip: 'test' },
          guard: { none: 'test' },
        }),
      ],
    },
    data: { state: [Tasks], publishes: [TaskMoved] },
    hooks: { takes: [{ hook: DoctorChecks }] },
    doctor: ['board-ok'],
  });
  const agenda = definePlugin({
    id: 'agenda',
    title: 'Agenda',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    needs: { board: BoardPort },
    data: { subscribes: [TaskMoved] },
    actions: {
      routes: [
        route('GET /v1/agenda', {
          minimum: 'authenticated',
          caller: 'any',
          audit: { skip: 'test' },
          guard: { none: 'test' },
        }),
      ],
    },
  });
  const voice = definePlugin({
    id: 'voice',
    title: 'Voice',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    actions: {
      routes: [
        route('GET /v1/voice', {
          minimum: 'authenticated',
          caller: 'any',
          audit: { skip: 'test' },
          guard: { none: 'test' },
        }),
      ],
    },
  });
  return [
    implementDaemon(gate, { build: () => ({ provides: { admission } }) }),
    implementDaemon(board, {
      build: ctx => {
        ctx.kernel.jobs.add({
          id: 'tick',
          schedule: { onceAfterStart: true, delay: milliseconds(0) },
          run: async () => {
            events.push('job');
            ctx.kernel.events.publish(TaskMoved, { card: 'F1' });
          },
        });
        return {
          provides: { board: { count: () => 1 } },
          routes: {
            'GET /v1/board': async () => {
              await ctx.kernel.state.write(Tasks, { format: 1, cards: ['F1'] });
              return jsonResponse({ cards: 1 });
            },
          },
          hooks: {
            'doctor.checks': () => [
              {
                id: 'board-ok',
                item: { id: 'board-ok', title: 'Board', run: async () => ({ state: 'ok', detail: 'fine' }) },
              },
            ],
          },
          doctor: {
            'board-ok': async () => ({ state: 'warn', detail: 'two cards are stale', fix: 'Run fy board tidy.' }),
          },
        };
      },
    }),
    implementDaemon(agenda, {
      build: ctx => ({
        routes: { 'GET /v1/agenda': async () => jsonResponse({ boardCount: ctx.needs.board.count() }) },
        subscribers: { 'board.card-moved': payload => void events.push(`heard:${payload.card}`) },
      }),
    }),
    skeletonDaemon(voice),
  ];
}

/**
 * Boards and agendas are off unless `config/plugins.yaml` says `work: on`, so a suite that exercises them says it first.
 * It goes through the owner's own door: a home is only made by a boot, so a fresh one is booted bare once; the edit is
 * held (turning `work` on is a loosening) until confirmed, exactly as for a person. A home that exists (a test that
 * wrote its own plugins.yaml) is left alone.
 */
async function workOn(home: string): Promise<void> {
  if (
    await stat(home).then(
      () => true,
      () => false,
    )
  )
    return;
  const bare = await bootRaw(home, ownerJudge(), []);
  await turnWorkOn(bare);
  await bare.stop();
}

/** An admission that lets the owner's config routes through, but never lets a loosening apply in the same act (it is held). */
const ownerJudge = (): Admission =>
  ({ ...recordingAdmission(), judgeConfigAccess: () => ({ allowed: true, mayLoosen: false }) }) as Admission;

/** Writes `work: on` as the owner and confirms the hold; returns what the write answered. */
/** A plugin that is off until its own line says `on`. */
const quiet = implementDaemon(
  definePlugin({ id: 'quiet', title: 'Quiet', version: '5.0.0', api: 5, core: false, startsOff: true, kinds: [] }),
  { build: () => ({}) },
);

async function turnWorkOn(host: RunningHost, file = 'work: on\n'): Promise<{ outcome: string; confirmed: boolean }> {
  const put = body(
    await host.dispatch(
      request('PUT', '/v1/config/file', { body: JSON.stringify({ path: 'plugins.yaml', text: file }) }),
    ),
  ) as { outcome: string; etag: string };
  if (put.outcome === 'applied') return { outcome: put.outcome, confirmed: true };
  const done = body(
    await host.dispatch(
      request('POST', '/v1/config/confirm', { body: JSON.stringify({ path: 'plugins.yaml', etag: put.etag }) }),
    ),
  ) as { confirmed: boolean };
  return { outcome: put.outcome, confirmed: done.confirmed };
}

async function boot(home: string, admission: Admission = recordingAdmission(), events: string[] = [], work = true) {
  if (work) await workOn(home);
  const host = await bootRaw(home, admission, events);
  running.push(host);
  return host;
}

/**
 * A home that EXISTS already (its `home.json` is there), as every home of today is. A home this start MAKES is new and is given
 * `work: on`, so a test that means the old default (Board, Agenda and Topics off) starts from an existing one.
 */
async function existingHome(home: string): Promise<void> {
  if (
    await stat(home).then(
      () => true,
      () => false,
    )
  )
    return;
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(
    `${home}/home.json`,
    JSON.stringify({ format: 1, createdBy: 'boot test', createdAt: '2026-12-01T00:00:00.000Z' }),
  );
}

async function bootRaw(home: string, admission: Admission, events: string[], madeNew = false) {
  if (!madeNew) await existingHome(home);
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: plugins(admission, events),
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  return outcome.host;
}

const body = (response: { body: string }): unknown => JSON.parse(response.body);

describe('boot (§7.6)', () => {
  test('the boot trace follows §7.6 and the start order the manifests imply', async () => {
    const host = await boot(await freshHome());
    await host.stop();
    expect(host.trace).toEqual([
      'home',
      'lock',
      'identity',
      'config',
      'check',
      'state:gate',
      'state:board',
      'state:agenda',
      'state:voice',
      'build:gate',
      'build:board',
      'build:agenda',
      'build:voice',
      'bind',
      'snapshot',
      'mount',
      'listen',
      'jobs',
      'stop:listen',
      'stop:jobs',
      'stop:voice',
      'stop:agenda',
      'stop:board',
      'stop:gate',
      'stop:kernel',
      'stop:lock',
    ]);
  });

  test('a fresh home gets home.json and a 0600 identity; a second boot keeps the same identity', async () => {
    const home = await freshHome();
    const first = await boot(home);
    const id = first.identity.daemonId;
    await first.stop();
    expect(JSON.parse(await readFile(`${home}/home.json`, 'utf8')).format).toBe(1);
    expect((await stat(`${home}/state/kernel/identity.json`)).mode & 0o777).toBe(0o600);
    expect((await stat(home)).mode & 0o777).toBe(0o700);
    const second = await boot(home);
    expect(second.identity.daemonId).toBe(id);
    expect(id).toMatch(/^fy_daemon_[A-Za-z0-9_-]{43}$/);
  });

  test('S50 a home the daemon cannot use is refused, never guessed, and nothing is touched', async () => {
    const home = await freshHome();
    await mkdir(home, { recursive: true });
    await writeFile(`${home}/notes.txt`, 'mine');
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      implementations: [],
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    });
    expect(outcome.kind).toBe('refused');
    expect(outcome.kind === 'refused' && outcome.sentence).toContain('has no home.json');
    expect(await readFile(`${home}/notes.txt`, 'utf8')).toBe('mine');
  });

  test("a refused home is marked as the home's fault and never calls onHomeOpened; a usable home calls it once", async () => {
    const stray = await freshHome();
    await mkdir(stray, { recursive: true });
    await writeFile(`${stray}/notes.txt`, 'mine');
    let opened = 0;
    const refused = await bootHost({
      home: stray,
      version: '5.0.0',
      implementations: [],
      adapters: realAdapters(stray, () => {}, { binary: 'fy' }),
      onHomeOpened: () => {
        opened += 1;
      },
    });
    expect(refused.kind === 'refused' && refused.cause).toBe('home');
    expect(opened).toBe(0);
    const fresh = await freshHome();
    const started = await bootHost({
      home: fresh,
      version: '5.0.0',
      implementations: [],
      adapters: realAdapters(fresh, () => {}, { binary: 'fy' }),
      onHomeOpened: () => {
        opened += 1;
      },
    });
    if (started.kind === 'running') running.push(started.host);
    expect(started.kind).toBe('running');
    expect(opened).toBe(1);
  });

  test('a damaged identity refuses the boot instead of minting a new one', async () => {
    const home = await freshHome();
    await (await boot(home)).stop();
    running.splice(0);
    await writeFile(`${home}/state/kernel/identity.json`, '{"format":2}');
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      implementations: [],
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    });
    expect(outcome.kind).toBe('refused');
  });

  test('routes are served behind admission; a need reaches its provider; a skeleton answers plugin_unavailable', async () => {
    const admission = recordingAdmission();
    const host = await boot(await freshHome(), admission);
    expect(body(await host.dispatch(request('GET', '/v1/board')))).toEqual({ cards: 1 });
    expect(body(await host.dispatch(request('GET', '/v1/agenda')))).toEqual({ boardCount: 1 });
    const skeleton = await host.dispatch(request('GET', '/v1/voice'));
    expect(skeleton.status).toBe(503);
    expect(body(skeleton)).toEqual({
      error: 'Voice is not built yet in this version of Ferretry.',
      code: 'plugin_unavailable',
    });
    expect(admission.asked).toEqual(['route GET /v1/board', 'route GET /v1/agenda', 'route GET /v1/voice']);
  });

  test('R-0097 GET /v1/health answers exactly the protocol, version and session.credential.1 pre-auth; /v1/plugins under a keep-everything projection lists every plugin', async () => {
    const host = await boot(
      await freshHome(),
      recordingAdmission(path => path === '/v1/health'),
    );
    // The whole unauthenticated answer, strictly: any new key leaking into it (a token, a digest, anything) fails here.
    const health = body(await host.dispatch(request('GET', '/v1/health')));
    expect(health).toStrictEqual({ protocol: 1, version: '5.0.0', build: 0, features: [SESSION_CREDENTIAL_FEATURE] });
    // A fy from before 5.0 reads this name to know a 401 here is the answer, never a reason to open the admin token.
    expect((health as { features: string[] }).features).toContain('session.credential.1');
    expect(JSON.stringify(health)).not.toMatch(/token|digest|fys_|secret/i);
    const permissive = await boot(await freshHome());
    const inventory = body(await permissive.dispatch(request('GET', '/v1/plugins'))) as { plugins: { id: string }[] };
    expect(inventory.plugins.map(plugin => plugin.id).sort()).toEqual(['agenda', 'board', 'gate', 'kernel', 'voice']);
    const glossary = body(await permissive.dispatch(request('GET', '/v1/glossary'))) as { words: { word: string }[] };
    expect(glossary.words.map(word => word.word)).toContain('home');
  });

  test('G158 jobs start after listen, events reach subscribers, doctor runs contributed checks first', async () => {
    const events: string[] = [];
    const host = await boot(await freshHome(), recordingAdmission(), events);
    for (let i = 0; i < 20 && events.length < 2; i += 1) await new Promise(resolve => setTimeout(resolve, 5));
    expect(events).toEqual(['job', 'heard:F1']);
    expect(await host.doctor()).toContainEqual({ plugin: 'board-ok', state: 'ok', detail: 'fine' });
    // the manifest's declared check, run from the half's `doctor` section
    expect(await host.doctor()).toContainEqual({
      plugin: 'board',
      check: 'board-ok',
      state: 'warn',
      detail: 'two cards are stale',
      fix: 'Run fy board tidy.',
    });
    // G158: contributed checks (reachability) come before the declared ones
    const lines = await host.doctor();
    const contributed = lines.findIndex(line => line.plugin === 'board-ok');
    const declared = lines.findIndex(line => line.check === 'board-ok');
    expect(contributed).toBeGreaterThanOrEqual(0);
    expect(contributed).toBeLessThan(declared);
  });

  test('a plugin turned off is not mounted, and what needs it is not started', async () => {
    const home = await freshHome();
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      implementations: plugins(recordingAdmission(), []),
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
      enabled: id => id !== 'board',
    });
    if (outcome.kind !== 'running') throw new Error('refused');
    running.push(outcome.host);
    expect((await outcome.host.dispatch(request('GET', '/v1/board'))).status).toBe(404);
    expect(outcome.host.plugins.get('agenda')?.status).toBe('refused');
  });

  test('a plugin whose build throws is failed, its dependents too, and the rest boots', async () => {
    const home = await freshHome();
    await workOn(home);
    const impls = plugins(recordingAdmission(), []).map(impl =>
      impl.manifest.id === 'board'
        ? implementDaemon(impl.manifest, {
            build: () => {
              throw new Error('no');
            },
          })
        : impl,
    );
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      implementations: impls,
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    });
    if (outcome.kind !== 'running') throw new Error('refused');
    running.push(outcome.host);
    expect(outcome.host.plugins.get('board')?.status).toBe('failed');
    expect(outcome.host.plugins.get('agenda')?.status).toBe('failed');
    expect((body(await outcome.host.dispatch(request('GET', '/v1/board'))) as { code: string }).code).toBe(
      'plugin_failed',
    );
  });

  test('a damaged state file makes the plugin answer store_damaged naming the file', async () => {
    const home = await freshHome();
    const first = await boot(home);
    await first.dispatch(request('GET', '/v1/board'));
    await first.stop();
    running.splice(0);
    await writeFile(`${home}/state/board/cards.json`, '{"format":9,"cards":[]}');
    const host = await boot(home);
    const response = await host.dispatch(request('GET', '/v1/board'));
    expect(response.status).toBe(503);
    expect((body(response) as { code: string; error: string }).code).toBe('store_damaged');
  });
});

describe('GET /v1/plugins is projected by Gate (§9.6)', () => {
  test('Gate’s projection decides what a caller sees; a throwing projection shows core only', async () => {
    const limited = {
      ...recordingAdmission(),
      inventory: (_request: unknown, entries: readonly { id: string }[]) =>
        entries.filter(entry => entry.id !== 'voice'),
    };
    const host = await boot(await freshHome(), limited as never);
    const seen = body(await host.dispatch(request('GET', '/v1/plugins'))) as { plugins: { id: string; on: boolean }[] };
    expect(seen.plugins.map(plugin => plugin.id).sort()).toEqual(['agenda', 'board', 'gate', 'kernel']);
    const broken = {
      ...recordingAdmission(),
      inventory: () => {
        throw new Error('x');
      },
    };
    const other = await boot(await freshHome(), broken as never);
    const core = body(await other.dispatch(request('GET', '/v1/plugins'))) as { plugins: { id: string }[] };
    expect(core.plugins.map(plugin => plugin.id)).toEqual(['kernel', 'gate']);
  });
});

describe('a NEW home starts with Agenda, Board and Topics on, and nothing waits for a yes', () => {
  const statusOf = async (host: RunningHost) =>
    body(await host.dispatch(request('GET', '/v1/config/status'))) as {
      pending: { path: string; etag: string; changes: string[] }[];
    };

  test("the three run from the first start, the file is the daemon's own text, nothing is pending, a second start keeps it", async () => {
    const home = await freshHome();
    const events: string[] = [];
    const first = await bootRaw(home, recordingAdmission(), events, true);
    running.push(first);
    expect(await readFile(`${home}/config/plugins.yaml`, 'utf8')).toBe(HOME_PLUGINS_TEXT);
    expect(first.plugins.get('board')?.status).toBe('serving');
    expect(first.plugins.get('agenda')?.status).toBe('serving');
    expect((await statusOf(first)).pending).toEqual([]);
    await first.stop();
    running.splice(0);
    const second = await bootRaw(home, recordingAdmission(), events);
    running.push(second);
    expect(second.plugins.get('board')?.status).toBe('serving');
    expect((await statusOf(second)).pending).toEqual([]);
    expect(await readFile(`${home}/config/plugins.yaml`, 'utf8')).toBe(HOME_PLUGINS_TEXT);
  });

  test('the text changed between the write and the first load is held, and the three stay off', async () => {
    const home = await freshHome();
    const adapters = realAdapters(home, () => {}, { binary: 'fy' });
    const meddling = {
      ...adapters,
      fs: {
        ...adapters.fs,
        writeAtomic: async (path: string, data: string | Uint8Array, mode?: number) => {
          await adapters.fs.writeAtomic(path, data, mode);
          if (path.endsWith('config/plugins.yaml'))
            await writeFile(path, `${HOME_PLUGINS_TEXT}plugins:\n  loops: on\n`);
        },
      },
    };
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      implementations: plugins(recordingAdmission(), []),
      adapters: meddling,
    });
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    running.push(outcome.host);
    expect(outcome.host.plugins.get('board')?.status).toBe('off');
    expect((await statusOf(outcome.host)).pending.map(entry => entry.path)).toEqual(['plugins.yaml']);
  });

  test("a home that exists, with the daemon's own text but no record of it (a start killed before its first load), asks once", async () => {
    const home = await freshHome();
    await (await bootRaw(home, recordingAdmission(), [])).stop();
    await writeFile(`${home}/config/plugins.yaml`, HOME_PLUGINS_TEXT);
    const host = await bootRaw(home, recordingAdmission(), []);
    running.push(host);
    expect(host.plugins.get('board')?.status).toBe('off');
    expect((await statusOf(host)).pending.map(entry => entry.path)).toEqual(['plugins.yaml']);
  });

  test('a home that exists with no file, no work line or work: off is not changed by any start', async () => {
    for (const file of [undefined, 'plugins:\n  loops: on\n', 'work: off\n']) {
      const home = await freshHome();
      await (await bootRaw(home, recordingAdmission(), [])).stop();
      if (file !== undefined) await writeFile(`${home}/config/plugins.yaml`, file);
      const host = await bootRaw(home, recordingAdmission(), []);
      running.push(host);
      expect(host.plugins.get('board')?.status).toBe('off');
      const found = await readFile(`${home}/config/plugins.yaml`, 'utf8').catch(() => undefined);
      expect(found).toBe(file);
      await host.stop();
      running.splice(0);
    }
  });
});

describe('config/plugins.yaml (§3.6)', () => {
  test('a plugin turned off in plugins.yaml is not mounted; core cannot be turned off', async () => {
    const home = await freshHome();
    await (await boot(home)).stop();
    running.splice(0);
    await writeFile(`${home}/config/plugins.yaml`, '# owner notes\nplugins:\n  voice: off\n  gate: off\n');
    const host = await boot(home);
    expect(host.plugins.get('voice')?.status).toBe('off');
    expect((await host.dispatch(request('GET', '/v1/voice'))).status).toBe(404);
    expect(host.plugins.get('gate')?.status).toBe('serving');
  });

  test('turning a plugin on is a loosening edit; turning it off is not', async () => {
    const { PluginsConfig } = await import('../../../plugin.ts');
    expect(PluginsConfig.loosens({ plugins: { voice: 'off' } }, { plugins: { voice: 'on' } })).toEqual([
      'turns voice on',
    ]);
    expect(PluginsConfig.loosens({ plugins: { voice: 'off' } }, { plugins: {} })).toEqual([
      'turns voice on (its off line was removed)',
    ]);
    expect(PluginsConfig.loosens({ plugins: {} }, { plugins: { voice: 'off' } })).toEqual([]);
    // Loops come on by their own line alone, and that line waits for the owner; a line of the watches moves nothing where they are on.
    const place = { names: () => [], startsOff: (id: string) => id === 'rounds' };
    const before = { work: 'on' as const, plugins: {} };
    expect(PluginsConfig.loosens(before, { work: 'on', plugins: { rounds: 'on' } }, place)).toEqual(['turns Loops on']);
    expect(PluginsConfig.loosens(before, { work: 'on', plugins: { loops: 'on' } }, place)).toEqual([]);
    const off = { work: 'on' as const, plugins: { loops: 'off' as const } };
    expect(PluginsConfig.loosens(off, { work: 'on', plugins: { loops: 'on' } }, place)).toEqual(['turns Watches on']);
  });
});

describe('config/plugins.yaml `work`: the one switch for Board and Agenda (O8-14 P2)', () => {
  /** What a daemon on `home` serves, with the sentence each refused plugin carries. */
  async function standing(home: string, events: string[] = []) {
    const host = await boot(home, recordingAdmission(), events, false);
    const board = await host.dispatch(request('GET', '/v1/board'));
    const agenda = await host.dispatch(request('GET', '/v1/agenda'));
    return { host, board: board.status, agenda: agenda.status };
  }

  test('with `work` absent, Board and Agenda are off: routes 404, no job runs, nothing else is touched', async () => {
    const events: string[] = [];
    const { host, board, agenda } = await standing(await freshHome(), events);
    expect(host.plugins.get('board')?.status).toBe('off');
    expect(host.plugins.get('agenda')?.status).toBe('off');
    expect(board).toBe(404);
    expect(agenda).toBe(404);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(events).toEqual([]);
    expect(host.plugins.get('voice')?.status).toBe('skeleton');
    expect(host.trace).not.toContain('build:board');
    // the inventory every client guard reads (`fy task`, `fy board`, the agenda verbs: "X is turned off") says off
    const seen = body(await host.dispatch(request('GET', '/v1/plugins'))) as { plugins: { id: string; on: boolean }[] };
    expect(
      seen.plugins.filter(plugin => plugin.id === 'board' || plugin.id === 'agenda').map(plugin => plugin.on),
    ).toEqual([false, false]);
  });

  test('`work: off` is the same as absent, and an own `on` line cannot turn a work plugin on without it', async () => {
    const home = await freshHome();
    await (await boot(home, recordingAdmission(), [], false)).stop();
    running.splice(0);
    await writeFile(`${home}/config/plugins.yaml`, 'work: off\nplugins:\n  board: on\n  agenda: on\n');
    const { host, board } = await standing(home);
    expect(host.plugins.get('board')?.status).toBe('off');
    expect(host.plugins.get('agenda')?.status).toBe('off');
    expect(board).toBe(404);
  });

  test('with `work: on`, today’s set is back: routes serve and the job runs', async () => {
    const events: string[] = [];
    const home = await freshHome();
    await workOn(home);
    const { host, board, agenda } = await standing(home, events);
    expect(host.plugins.get('board')?.status).toBe('serving');
    expect(host.plugins.get('agenda')?.status).toBe('serving');
    expect(board).toBe(200);
    expect(agenda).toBe(200);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(events).toContain('job');
  });

  test('writing `work: on` is held for the owner, and Board stays off until it is confirmed', async () => {
    const home = await freshHome();
    const bare = await boot(home, ownerJudge(), [], false);
    const { outcome, confirmed } = await turnWorkOn(bare);
    expect(outcome).toBe('pending');
    expect(confirmed).toBe(true);
    await bare.stop();
    running.splice(0);
    const { host, board } = await standing(home);
    expect(host.plugins.get('board')?.status).toBe('serving');
    expect(board).toBe(200);
  });

  test('a hand-edited `work: on` nobody confirmed is held: the tighter version (work off) stays in effect', async () => {
    const home = await freshHome();
    await (await boot(home, recordingAdmission(), [], false)).stop();
    running.splice(0);
    await writeFile(`${home}/config/plugins.yaml`, 'work: on\n');
    const { host, board } = await standing(home);
    expect(host.plugins.get('board')?.status).toBe('off');
    expect(board).toBe(404);
  });

  describe('the last-accepted-set recovery does not bypass the work switch', () => {
    interface AccountsApi {
      ready(): boolean;
    }
    const AccountsPort = definePort<AccountsApi>('accounts');

    /**
     * A daemon on a home that carries a pre-P2 accepted graph (Board and Agenda in it) and a plugins.yaml that strands
     * an UNRELATED plugin (Pulls needs Accounts, which the file turns off), so boot takes the recovery path.
     */
    async function recovering(
      yaml: string,
      confirmedWorkOn = false,
      withTopics = false,
      namedInSet = false,
      quietConfirmed = false,
    ) {
      const home = await freshHome();
      // a home is only made by a boot, so it is booted bare once and then given the pre-P2 files
      const bare = await bootRaw(home, ownerJudge(), []);
      // `quietConfirmed`: the owner's line `quiet: on` is confirmed first (the hold is lifted), as a start of an ordinary home would have it
      if (confirmedWorkOn) await turnWorkOn(bare, quietConfirmed ? 'work: on\nplugins:\n  quiet: on\n' : undefined);
      await bare.stop();
      await mkdir(`${home}/config`, { recursive: true });
      await mkdir(`${home}/state/kernel`, { recursive: true });
      await writeFile(
        `${home}/state/kernel/plugins-accepted.json`,
        `${JSON.stringify({ format: 1, enabled: ['accounts', 'agenda', 'board', 'gate', 'pulls', 'quiet', 'voice', ...(namedInSet ? ['topics'] : [])] })}\n`,
      );
      await writeFile(`${home}/config/plugins.yaml`, yaml);
      const accounts = definePlugin({
        id: 'accounts',
        title: 'Git Accounts',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        provides: { accounts: AccountsPort },
      });
      const pulls = definePlugin({
        id: 'pulls',
        title: 'Pulls',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        needs: { accounts: AccountsPort },
        actions: {
          routes: [
            route('GET /v1/pulls', {
              minimum: 'authenticated',
              caller: 'any',
              audit: { skip: 'test' },
              guard: { none: 'test' },
            }),
          ],
        },
      });
      const outcome = await bootHost({
        home,
        version: '5.0.0',
        implementations: [
          ...plugins(recordingAdmission(), []),
          implementDaemon(accounts, { build: () => ({ provides: { accounts: { ready: () => true } } }) }),
          quiet,
          ...(withTopics
            ? [
                implementDaemon(
                  definePlugin({
                    id: 'topics',
                    title: 'Topics',
                    version: '5.0.0',
                    api: 5,
                    core: false,
                    kinds: [],
                  }),
                  { build: () => ({}) },
                ),
              ]
            : []),
          implementDaemon(pulls, {
            build: () => ({ routes: { 'GET /v1/pulls': async () => jsonResponse({ pulls: 0 }) } }),
          }),
        ],
        adapters: realAdapters(home, () => {}, { binary: 'fy' }),
      });
      if (outcome.kind !== 'running') throw new Error(outcome.sentence);
      running.push(outcome.host);
      const host = outcome.host;
      const status = async (path: string): Promise<number> => (await host.dispatch(request('GET', path))).status;
      return {
        host,
        board: await status('/v1/board'),
        agenda: await status('/v1/agenda'),
        pulls: await status('/v1/pulls'),
        topics: host.plugins.get('topics')?.status,
        quiet: host.plugins.get('quiet')?.status,
      };
    }

    test('`work` absent: Board and Agenda answer 404 while the unrelated recovery still serves what it kept', async () => {
      const { host, board, agenda, pulls } = await recovering('plugins:\n  accounts: off\n');
      // the recovery is on (the note names the line), and unchanged for the unrelated plugin
      const note = (await host.doctor()).find(line => line.plugin === 'kernel' && line.detail.includes('plugins.yaml'));
      expect(note?.state).toBe('warn');
      // it names what the owner turned off that Pulls needs, never Board or Agenda (the work switch turned those off)
      expect(note?.detail).toContain('Git Accounts');
      expect(note?.detail).not.toContain('Board');
      expect(note?.detail).not.toContain('Agenda');
      expect(host.plugins.get('pulls')?.status).toBe('serving');
      // nor does the accepted set bring back a plugin that starts off
      expect(host.plugins.get('quiet')?.status).toBe('off');
      expect(pulls).toBe(200);
      // the work switch still wins
      expect(host.plugins.get('board')?.status).toBe('off');
      expect(host.plugins.get('agenda')?.status).toBe('off');
      expect(board).toBe(404);
      expect(agenda).toBe(404);
    });

    test('`work: off`: the same', async () => {
      const { host, board, agenda, pulls } = await recovering('work: off\nplugins:\n  accounts: off\n  board: on\n');
      expect(host.plugins.get('pulls')?.status).toBe('serving');
      expect(pulls).toBe(200);
      expect(board).toBe(404);
      expect(agenda).toBe(404);
    });

    // No home with `work: on` loses topics by itself: an accepted set an older build wrote does not name them, and only the owner's own line turns them off.
    test('`work: on`, topics not in the accepted set an older build wrote, and no line turns them off: they stay ON', async () => {
      const { topics } = await recovering('work: on\nplugins:\n  accounts: off\n', true, true);
      expect(topics).toBe('serving');
    });

    // The FIRST start of this build over a home the older build made (`work: on` in effect, no `topics` line, a set that does not name topics): nothing is stranded, so
    // no fall back runs, and the plain rule alone decides. Topics must be serving, with Board and Agenda, not off until somebody turns them on.
    test('first start over an older home: `work: on` in effect, no topics line, a set without topics: topics serve with Board and Agenda', async () => {
      const { topics, board, agenda } = await recovering('work: on\n', true, true);
      expect([topics, board, agenda]).toEqual(['serving', 200, 200]);
    });

    test('topics ride the work switch: with no `work: on` they are off on the recovered set, as Board and Agenda are', async () => {
      const { topics } = await recovering('plugins:\n  accounts: off\n', false, true);
      expect(topics).toBe('off');
    });

    test('the owner\u2019s own line `topics: off` keeps them off, and any other plugin missing from that set stays off as before', async () => {
      const { topics, host } = await recovering('work: on\nplugins:\n  accounts: off\n  topics: off\n', true, true);
      expect(topics).toBe('off');
      expect(host.plugins.get('voice')?.status).not.toBe('serving');
    });

    test('his own `topics: off` wins even over an accepted set that names topics (a fall back never turns them on against his word)', async () => {
      const { topics } = await recovering('work: on\nplugins:\n  accounts: off\n  topics: off\n', true, true, true);
      expect(topics).toBe('off');
      const named = await recovering('work: on\nplugins:\n  accounts: off\n', true, true, true);
      expect(named.topics).toBe('serving');
    });

    test('one fall back, both rules: topics missing from the set stay on unless his line says off, and a plugin that starts off stays off (its own confirmed line is the row above)', async () => {
      const plain = await recovering('work: on\nplugins:\n  accounts: off\n', true, true);
      expect([plain.topics, plain.quiet]).toEqual(['serving', 'off']);
      const topicsOff = await recovering('work: on\nplugins:\n  accounts: off\n  topics: off\n', true, true);
      expect([topicsOff.topics, topicsOff.quiet]).toEqual(['off', 'off']);
    });

    test('one fall back, the third rule: a plugin that starts off and has its own CONFIRMED `on` line comes on, with topics', async () => {
      const both = await recovering('work: on\nplugins:\n  accounts: off\n  quiet: on\n', true, true, false, true);
      expect([both.topics, both.quiet]).toEqual(['serving', 'serving']);
    });

    test('simple mode keeps only the chat set: topics are no longer in it, so they are off on the recovered set', async () => {
      const { topics } = await recovering('simple: on\nplugins:\n  accounts: off\n', false, true);
      expect(topics).toBe('off');
    });

    test('`work: on`: the recovered set keeps Board and Agenda, as before', async () => {
      const { board, agenda, pulls } = await recovering('work: on\nplugins:\n  accounts: off\n', true);
      expect(pulls).toBe(200);
      expect(board).toBe(200);
      expect(agenda).toBe(200);
    });
  });

  test('a work plugin is on only if `work: on` AND its own line is not off', async () => {
    const { pluginsYamlSaysOn } = await import('../../../plugin.ts');
    expect(pluginsYamlSaysOn(undefined, 'board')).toBe(false);
    expect(pluginsYamlSaysOn({ plugins: {} }, 'agenda')).toBe(false);
    expect(pluginsYamlSaysOn({ work: 'off', plugins: { board: 'on' } }, 'board')).toBe(false);
    expect(pluginsYamlSaysOn({ work: 'on', plugins: {} }, 'board')).toBe(true);
    expect(pluginsYamlSaysOn({ work: 'on', plugins: { board: 'off' } }, 'board')).toBe(false);
    expect(pluginsYamlSaysOn({ work: 'on', plugins: { board: 'off' } }, 'agenda')).toBe(true);
    // everything else keeps today's rule: on unless its own line says off
    expect(pluginsYamlSaysOn(undefined, 'voice')).toBe(true);
    expect(pluginsYamlSaysOn({ plugins: { voice: 'off' } }, 'voice')).toBe(false);
  });

  test('a plugin that starts off is on only by its own line', async () => {
    const { pluginsYamlSaysOn } = await import('../../../plugin.ts');
    expect(pluginsYamlSaysOn(undefined, 'quiet', false, true)).toBe(false);
    expect(pluginsYamlSaysOn({ work: 'on', plugins: {} }, 'quiet', false, true)).toBe(false);
    expect(pluginsYamlSaysOn({ plugins: { quiet: 'on' } }, 'quiet', false, true)).toBe(true);
    expect(pluginsYamlSaysOn({ simple: 'on', plugins: { quiet: 'on' } }, 'quiet', false, true)).toBe(false);
  });

  test('turning `work` on is a held loosening; turning it off, or leaving it, is not', async () => {
    const { PluginsConfig } = await import('../../../plugin.ts');
    expect(PluginsConfig.loosens(undefined, { work: 'on', plugins: {} })).toEqual([
      'turns work on (Board, Agenda and Topics start)',
    ]);
    expect(PluginsConfig.loosens({ plugins: {} }, { work: 'on', plugins: {} })).toHaveLength(1);
    expect(PluginsConfig.loosens({ work: 'off', plugins: {} }, { work: 'on', plugins: {} })).toHaveLength(1);
    expect(PluginsConfig.loosens({ work: 'on', plugins: {} }, { work: 'on', plugins: {} })).toEqual([]);
    expect(PluginsConfig.loosens({ work: 'on', plugins: {} }, { work: 'off', plugins: {} })).toEqual([]);
    expect(PluginsConfig.loosens({ work: 'on', plugins: {} }, { plugins: {} })).toEqual([]);
  });
});

describe('a plugin that starts off, on a real boot', () => {
  const start = async (home: string) => {
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      implementations: [...plugins(ownerJudge(), []), quiet],
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    });
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    running.push(outcome.host);
    return outcome.host;
  };
  const again = async (host: RunningHost, home: string) => {
    await host.stop();
    running.splice(0);
    return await start(home);
  };

  test('is off with no line and after a line nobody confirmed; its confirmed line starts it', async () => {
    const home = await freshHome();
    let host = await start(home);
    expect(host.plugins.get('quiet')?.status).toBe('off');
    expect(host.plugins.get('voice')?.status).not.toBe('off');

    await mkdir(`${home}/config`, { recursive: true });
    await writeFile(`${home}/config/plugins.yaml`, 'plugins:\n  quiet: on\n');
    host = await again(host, home);
    expect(host.plugins.get('quiet')?.status).toBe('off');

    const held = body(await host.dispatch(request('GET', '/v1/config/status'))) as {
      pending: { path: string; etag: string; changes: string[] }[];
    };
    expect(held.pending).toMatchObject([{ path: 'plugins.yaml', changes: ['turns quiet on'] }]);
    await host.dispatch(
      request('POST', '/v1/config/confirm', {
        body: JSON.stringify({ path: 'plugins.yaml', etag: held.pending[0]?.etag }),
      }),
    );
    host = await again(host, home);
    expect(host.plugins.get('quiet')?.status).not.toBe('off');
  });
});

describe('RR R247 HostOptions.timings on a real boot', () => {
  test('R247 the timings fyd parsed reach every daemon half as kernel.timings', async () => {
    const home = await freshHome();
    let idleDayMs = 0;
    const access = implementDaemon(
      definePlugin({ id: 'idle', title: 'Idle', version: '5.0.0', api: 5, core: false, kinds: [] }),
      {
        build: ctx => {
          idleDayMs = ctx.kernel.timings.idleDayMs;
          return {};
        },
      },
    );
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      implementations: [access],
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
      timings: { lease: { leaseMs: 6_000, renewLeadMs: 2_000, maxSessionMs: 20_000 }, idleDayMs: 5_000 },
    });
    if (outcome.kind === 'refused') throw new Error(outcome.sentence);
    running.push(outcome.host);
    expect(idleDayMs).toBe(5_000);
  });
});

describe('state/kernel/plugins-accepted.json (§2.4): the last enabled set the daemon accepted', () => {
  test('a resolved boot records its set (format 1, 0600); a plugins.yaml that strands a plugin boots that set and names the line', async () => {
    const home = await freshHome();
    await (await boot(home)).stop();
    running.splice(0);
    const accepted = JSON.parse(await readFile(`${home}/state/kernel/plugins-accepted.json`, 'utf8')) as {
      format: number;
      enabled: string[];
    };
    expect(accepted.format).toBe(1);
    expect(accepted.enabled).toContain('board');
    expect(accepted.enabled).toContain('agenda');
    expect((await stat(`${home}/state/kernel/plugins-accepted.json`)).mode & 0o777).toBe(0o600);
    // Agenda needs Board: turning Board off by hand strands Agenda, so the accepted set is kept
    await writeFile(`${home}/config/plugins.yaml`, 'work: on\nplugins:\n  board: off\n');
    const host = await boot(home);
    expect(host.plugins.get('board')?.status).toBe('serving');
    expect(host.plugins.get('agenda')?.status).toBe('serving');
    const note = (await host.doctor()).find(line => line.plugin === 'kernel' && line.detail.includes('plugins.yaml'));
    expect(note?.state).toBe('warn');
    expect(note?.detail).toContain('line 3');
    expect(note?.detail).toContain('Board');
  });

  test('a plugins.yaml that strands nothing is accepted and recorded', async () => {
    const home = await freshHome();
    await (await boot(home)).stop();
    running.splice(0);
    await writeFile(`${home}/config/plugins.yaml`, 'plugins:\n  voice: off\n');
    const host = await boot(home);
    expect(host.plugins.get('voice')?.status).toBe('off');
    const accepted = JSON.parse(await readFile(`${home}/state/kernel/plugins-accepted.json`, 'utf8')) as {
      enabled: string[];
    };
    expect(accepted.enabled).not.toContain('voice');
  });
});
