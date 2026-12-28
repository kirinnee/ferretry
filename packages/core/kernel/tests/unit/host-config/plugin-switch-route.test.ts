/**
 * `POST /v1/plugins/switch` (S7a): `fy plugin on|off`'s rules behind a screen, admitted by Gate's per-file verdict for
 * `plugins.yaml` and written by the one config writer, so a switch that loosens is HELD exactly as `PUT /v1/config/file` holds it.
 */
import { describe, expect, test } from 'bun:test';
import type { Admission, ConfigAccessJudgement, ConfigAccessVerdict } from '../../../contract/bound.ts';
import { ApiError, type ApiRequest, errorResponse, headersFrom, queryFrom } from '../../../contract/http.ts';
import type { ConfigFilesWriter } from '../../../contract/ports.ts';
import type { HeldWriter } from '../../../host/config/held-requests.ts';
import { pluginSwitchRoute, type SwitchableManifest } from '../../../host/config/plugin-switch-route.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { localArrival } from '../../../host/listener.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import kernelManifest, { PluginsConfig } from '../../../plugin.ts';
import { captureLog, HOME, manualClock } from './support.ts';

const PLUGINS = `${HOME}/config/plugins.yaml`;
const port = (name: string) => ({ [name]: { name } });
/** `streaming` needs nothing; `voice` needs `speech` (provided by `speaker`); `board` and `agenda` are the work pair; `gate` is core. */
const MANIFESTS: readonly SwitchableManifest[] = [
  { id: 'gate', title: 'Gate', core: true },
  { id: 'chat', title: 'Chat', core: false, chatSet: true },
  { id: 'streaming', title: 'Live replies', core: false },
  { id: 'speaker', title: 'Speaker', core: false, provides: port('speech') },
  { id: 'voice', title: 'Voice', core: false, needs: port('speech') },
  { id: 'captions', title: 'Captions', core: false, needs: port('speech') },
  { id: 'basement', title: 'Basement', core: false, provides: port('base') },
  { id: 'combo', title: 'Combo', core: false, needs: { ...port('speech'), ...port('base') } },
  { id: 'board', title: 'Board', core: false },
  { id: 'agenda', title: 'Agenda', core: false },
  { id: 'quiet', title: 'Quiet', core: false, startsOff: true },
  { id: 'topics', title: 'Topics', core: false },
];

type Judge = (input: ConfigAccessJudgement) => ConfigAccessVerdict;

function world(
  options: {
    judge?: Judge;
    running?: Record<string, boolean>;
    writer?: (real: ConfigFilesWriter) => ConfigFilesWriter;
    text?: string;
  } = {},
) {
  const fs = createMemoryHostFs();
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    defs: [{ plugin: 'kernel', def: PluginsConfig }],
    startsOff: new Set(MANIFESTS.filter(manifest => manifest.startsOff === true).map(manifest => manifest.id)),
  });
  const asked: ConfigAccessJudgement[] = [];
  const gate = {
    judgeConfigAccess: (input: ConfigAccessJudgement) => {
      asked.push(input);
      return (options.judge ?? (() => ({ allowed: true, mayLoosen: true })))(input);
    },
  } as unknown as Admission;
  /** Every write that claimed itself: who, which file, and the etag it was held under. */
  const claimed: { readonly by: HeldWriter; readonly path: string; heldEtag?: string | undefined; settled: boolean }[] =
    [];
  const running = options.running ?? { streaming: true, speaker: true, voice: true, board: false, agenda: false };
  const routes = pluginSwitchRoute({
    writer: () => (options.writer === undefined ? files.writer() : options.writer(files.writer())),
    admission: () => gate,
    home: HOME,
    binary: 'fy',
    manifests: () => MANIFESTS,
    running: id => running[id],
    held: {
      writing: (by, path) => {
        const entry: (typeof claimed)[number] = { by, path, settled: false };
        claimed.push(entry);
        return heldEtag => {
          entry.heldEtag = heldEtag;
          entry.settled = true;
        };
      },
    },
  });
  const handler = routes['POST /v1/plugins/switch'];
  const call = (body: unknown) =>
    ({
      request: {
        method: 'POST',
        path: '/v1/plugins/switch',
        query: queryFrom([]),
        headers: headersFrom({}),
        arrival: localArrival(true),
        text: async () => JSON.stringify(body),
      } satisfies ApiRequest,
      params: new Map<string, string>(),
    }) as never;
  return {
    asked,
    claimed,
    files,
    fs,
    post: (body: unknown) => handler(call(body)),
    plan: () => routes['GET /v1/plugins/simple'](call(undefined)),
  };
}

const json = (response: { body: string }) => JSON.parse(response.body) as Record<string, unknown>;
async function refusal(act: () => Promise<unknown>): Promise<ApiError> {
  try {
    await act();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('POST /v1/plugins/switch is declared as PUT /v1/config/file is, for plugins.yaml', () => {
  test('the same admission fields: operator, person only, fleet.use, noStore, the same record', () => {
    const declared = (key: string) => kernelManifest.actions?.routes.find(route => route.key === key);
    const put = declared('PUT /v1/config/file');
    const swtch = declared('POST /v1/plugins/switch');
    for (const field of ['minimum', 'caller', 'capability', 'noStore', 'audit'] as const)
      expect(swtch?.[field as keyof typeof swtch]).toEqual(put?.[field as keyof typeof put]);
    expect(swtch).not.toHaveProperty('ferretDoor');
  });
});

describe('what a switch is refused for, before anything is read or written', () => {
  test('a body that is not { id, to } is a 400; a plugin that is not here is a 404', async () => {
    const w = world();
    expect((await refusal(() => w.post({ id: 'streaming', to: 'maybe' }))).status).toBe(400);
    const missing = await refusal(() => w.post({ id: 'nope', to: 'off' }));
    expect([missing.status, missing.code]).toEqual([404, 'unknown_plugin']);
    expect(w.asked).toEqual([]);
  });

  test('a core piece is never switched', async () => {
    const w = world();
    const core = await refusal(() => w.post({ id: 'gate', to: 'off' }));
    expect([core.status, core.code, core.message]).toEqual([
      400,
      'core_plugin',
      'Gate is a core piece; core pieces cannot be turned on or off',
    ]);
  });

  test('topics are switched alone: off writes only their own line, on writes work: on and an off line for Board and Agenda', async () => {
    const off = world({ running: { topics: true } });
    await off.files.reload();
    await off.files.write('kernel', PluginsConfig, undefined, 'work: on\n', { confirmedLoosening: true });
    const done = json(await off.post({ id: 'topics', to: 'off' }));
    expect(done).toMatchObject({ outcome: 'applied', ids: ['topics'], shown: ['topics'], restartNeeded: true });
    expect(off.fs.snapshot().get(PLUGINS) ?? '').toContain('topics: off');
    const on = world({ running: { board: false, agenda: false, topics: false } });
    await on.files.reload();
    expect(json(await on.post({ id: 'topics', to: 'on' }))).toMatchObject({
      ids: ['topics'],
      shown: ['topics'],
    });
    const written = on.fs.snapshot().get(PLUGINS) ?? '';
    expect(written).toContain('work: on');
    expect(written).toContain('board: off');
    expect(written).toContain('agenda: off');
  });

  test('turning one off names what needs it and writes nothing until it is confirmed; the confirmation takes them along', async () => {
    const w = world();
    const refused = await w.post({ id: 'speaker', to: 'off' });
    expect([refused.status, json(refused)]).toEqual([
      409,
      { error: 'Speaker is needed by Voice; turning it off stops them too', code: 'plugin_needed_by', ids: ['voice'] },
    ]);
    expect(w.fs.snapshot().has(PLUGINS)).toBe(false);
    const done = json(await w.post({ id: 'speaker', to: 'off', withDependents: true }));
    expect(done).toMatchObject({
      outcome: 'applied',
      ids: ['speaker', 'voice'],
      shown: ['speaker', 'voice'],
      restartNeeded: true,
    });
    expect(w.fs.snapshot().get(PLUGINS)).toContain('speaker: off');
    expect(w.fs.snapshot().get(PLUGINS)).toContain('voice: off');
  });

  test('two or more dependents are named in a list; two needs that are off are said in the plural', async () => {
    const w = world({ running: { speaker: true, voice: true, captions: true, combo: true, basement: false } });
    const many = json(await w.post({ id: 'speaker', to: 'off' }));
    expect(many).toMatchObject({
      error: 'Speaker is needed by Captions, Combo and Voice; turning it off stops them too',
      ids: ['captions', 'combo', 'voice'],
    });
    const off = world({ running: { speaker: false, basement: false, combo: false } });
    expect(json(await off.post({ id: 'combo', to: 'on' }))).toMatchObject({
      error: 'Combo needs Speaker and Basement, which are off',
      ids: ['speaker', 'basement'],
    });
  });

  test('turning one on names what it needs that is off; the confirmation turns them on too', async () => {
    const w = world({ running: { streaming: true, speaker: false, voice: false } });
    const refused = await w.post({ id: 'voice', to: 'on' });
    expect([refused.status, json(refused)]).toEqual([
      409,
      { error: 'Voice needs Speaker, which is off', code: 'plugin_needs_off', ids: ['speaker'] },
    ]);
    const plural = world({ running: { speaker: false, voice: false, streaming: false, board: false, agenda: false } });
    // a plugin needing two off ones says "are": the pair of work plugins have no needs, so this is the singular case again
    expect(json(await plural.post({ id: 'voice', to: 'on', withNeeds: true }))).toMatchObject({
      ids: ['voice', 'speaker'],
    });
  });
});

describe('while simple mode is on', () => {
  test('a switch is written but says it changes nothing: simpleMode is on the answer and no restart is asked', async () => {
    const w = world();
    await w.files.reload();
    await w.files.write('kernel', PluginsConfig, undefined, 'simple: on\n');
    const done = json(await w.post({ id: 'streaming', to: 'off' }));
    expect(done).toMatchObject({ outcome: 'applied', simpleMode: true, restartNeeded: false });
    const again = json(await w.post({ id: 'streaming', to: 'off' }));
    expect(again).toMatchObject({ outcome: 'unchanged', simpleMode: true, restartNeeded: false });
    const normal = world();
    await normal.files.reload();
    expect(json(await normal.post({ id: 'streaming', to: 'off' }))).not.toHaveProperty('simpleMode');
  });

  test('GET /v1/plugins/simple lists the running plugins that go off and everything that stays', async () => {
    const w = world();
    const answer = json(await w.plan()) as { goesOff: { id: string }[]; stays: { id: string }[] };
    expect(answer.goesOff.map(plugin => plugin.id)).toEqual(['streaming', 'speaker', 'voice']);
    expect(answer.stays.map(plugin => plugin.id)).toEqual(['gate', 'chat']);
    const declared = kernelManifest.actions?.routes.find(route => route.key === 'GET /v1/plugins/simple');
    expect(declared?.minimum).toBe('operator');
  });
});

describe('what a switch writes', () => {
  test('streaming off tightens: written at once, comments kept, restart needed because the daemon still runs it', async () => {
    const w = world();
    await w.files.reload();
    await w.files.write('kernel', PluginsConfig, undefined, '# mine\nplugins:\n  voice: on # keep\n');
    const done = json(await w.post({ id: 'streaming', to: 'off' }));
    expect(done).toMatchObject({
      outcome: 'applied',
      to: 'off',
      ids: ['streaming'],
      shown: ['streaming'],
      restartNeeded: true,
    });
    expect(typeof done.etag).toBe('string');
    const text = w.fs.snapshot().get(PLUGINS) ?? '';
    expect(text).toContain('# mine');
    expect(text).toContain('voice: on # keep');
    expect(text).toContain('streaming: off');
    expect(w.asked).toMatchObject([{ plugin: 'kernel', path: 'plugins.yaml', act: 'write' }]);
  });

  test('a file that already says so is "unchanged"; a restart is needed only when the daemon runs it the other way', async () => {
    const w = world();
    await w.files.reload();
    await w.files.write('kernel', PluginsConfig, undefined, 'plugins:\n  streaming: off\n');
    const behind = json(await w.post({ id: 'streaming', to: 'off' }));
    expect(behind).toMatchObject({ outcome: 'unchanged', restartNeeded: true });
    const level = json(await w.post({ id: 'board', to: 'off' }));
    expect(level).toMatchObject({ outcome: 'unchanged', restartNeeded: false });
  });

  test('turning one on loosens: from a call Gate does not let loosen it is HELD, the tighter file stays and no restart is asked yet', async () => {
    const w = world({
      judge: input => (input.act === 'write' ? { allowed: true, mayLoosen: false } : { allowed: true }),
      running: { streaming: false },
    });
    await w.files.reload();
    await w.files.write('kernel', PluginsConfig, undefined, 'plugins:\n  streaming: off\n', {
      confirmedLoosening: true,
    });
    const held = json(await w.post({ id: 'streaming', to: 'on' }));
    expect(held).toMatchObject({ outcome: 'pending', restartNeeded: false, changes: ['turns streaming on'] });
    // The edit is on disk but HELD: the version in effect is still the tighter one.
    expect(w.files.writer().held()).toHaveLength(1);
    expect(w.files.port('kernel').file(PluginsConfig)?.plugins.streaming).toBe('off');
  });

  test("a device with a fresh passkey: Gate's claim is what puts the loosening into effect, taken once", async () => {
    let claims = 0;
    const claim = (): boolean => {
      claims += 1;
      return true;
    };
    const w = world({
      judge: input =>
        input.act === 'write' ? { allowed: true, mayLoosen: false, claimLoosening: claim } : { allowed: true },
      running: { board: false, agenda: false },
    });
    const done = json(await w.post({ id: 'board', to: 'on' }));
    expect(done).toMatchObject({
      outcome: 'applied',
      ids: ['board'],
      shown: ['board'],
      restartNeeded: true,
    });
    expect(claims).toBe(1);
    expect(w.fs.snapshot().get(PLUGINS)).toContain('work: on');
  });

  /** Gate's judge of a paired device: a write may loosen only on a proof, and a confirm without one asks for it. */
  const pairedDevice = (proof: { held: boolean }): Judge => {
    const take = (): boolean => {
      const had = proof.held;
      proof.held = false;
      return had;
    };
    return input => {
      if (input.act === 'write') return { allowed: true, mayLoosen: false, claimLoosening: take };
      return take()
        ? { allowed: true }
        : { allowed: false, response: errorResponse(403, 'needs a passkey', 'grant_step_up_required') };
    };
  };

  test('from a paired device with no proof the passkey is ASKED FOR first: nothing is written, nothing waits; the press sent again is in effect', async () => {
    const proof = { held: false };
    const w = world({ judge: pairedDevice(proof), running: { board: false, agenda: false } });
    await w.files.reload();
    const asked = await w.post({ id: 'board', to: 'on' });
    expect([asked.status, json(asked).code]).toEqual([403, 'grant_step_up_required']);
    expect(w.fs.snapshot().has(PLUGINS)).toBe(false);
    expect(w.files.writer().held()).toEqual([]);
    expect(w.claimed).toMatchObject([{ by: { owner: true }, path: 'plugins.yaml', settled: true }]);
    expect(w.claimed[0]?.heldEtag).toBeUndefined();
    // The shell shows its passkey prompt and sends the same press again.
    proof.held = true;
    expect(json(await w.post({ id: 'board', to: 'on' }))).toMatchObject({
      outcome: 'applied',
      shown: ['board'],
      restartNeeded: true,
    });
    expect(w.files.writer().held()).toEqual([]);
    expect(w.files.port('kernel').file(PluginsConfig)?.work).toBe('on');
    expect(proof.held).toBe(false);
  });

  test('turning one OFF asks for no passkey and takes no proof', async () => {
    const proof = { held: true };
    const w = world({ judge: pairedDevice(proof) });
    expect(json(await w.post({ id: 'streaming', to: 'off' }))).toMatchObject({ outcome: 'applied' });
    expect(proof.held).toBe(true);
  });

  test('over a change that already waits the press is held whole, claimed as the person’s own, and takes no proof', async () => {
    const proof = { held: true };
    const w = world({ judge: pairedDevice(proof), running: { board: false, agenda: false, speaker: false } });
    await w.files.reload();
    await w.files.write('kernel', PluginsConfig, undefined, 'plugins:\n  speaker: off\n');
    // A hand edit turns Speaker on: held.
    w.fs.seed(PLUGINS, 'plugins:\n  speaker: on\n');
    await w.files.reload();
    expect(w.files.writer().held()).toHaveLength(1);
    const answer = json(await w.post({ id: 'board', to: 'on' }));
    expect(answer).toMatchObject({ outcome: 'pending', restartNeeded: false });
    expect(answer.changes).toEqual(['turns work on (Board starts)', 'turns speaker on']);
    // Neither the press nor the hand edit is in effect, and the proof is still there for the Confirm.
    expect(w.files.port('kernel').file(PluginsConfig)).toEqual({ plugins: { speaker: 'off' } });
    expect(proof.held).toBe(true);
    expect(w.claimed).toMatchObject([{ by: { owner: true }, path: 'plugins.yaml', heldEtag: answer.etag }]);
  });

  test('a change that began to wait while the switch was being written is a 409 to try again, never a silent hold', async () => {
    const w = world({
      judge: pairedDevice({ held: false }),
      running: { board: false, agenda: false },
      writer: real => ({
        ...wrap(real),
        write: async () => ({ kind: 'refused' as const, reason: 'would_hold' as const, issues: [], sentences: ['x'] }),
      }),
    });
    const moved = await refusal(() => w.post({ id: 'board', to: 'on' }));
    expect([moved.status, moved.code]).toEqual([409, 'config_conflict']);
  });

  test('a repeat switch while the first is HELD for the owner is still pending, never "restart to apply"', async () => {
    const w = world({
      judge: input => (input.act === 'write' ? { allowed: true, mayLoosen: false } : { allowed: true }),
      running: { streaming: false },
    });
    await w.files.reload();
    await w.files.write('kernel', PluginsConfig, undefined, 'plugins:\n  streaming: off\n', {
      confirmedLoosening: true,
    });
    const first = json(await w.post({ id: 'streaming', to: 'on' }));
    const again = json(await w.post({ id: 'streaming', to: 'on' }));
    expect(first).toMatchObject({ outcome: 'pending', restartNeeded: false });
    expect(again).toMatchObject({ outcome: 'pending', restartNeeded: false, changes: ['turns streaming on'] });
    expect(typeof again.etag).toBe('string');
    expect(w.files.writer().held()).toHaveLength(1);
  });

  test('a held edit that is SOME OTHER change does not make this switch pending: the version in effect already says it', async () => {
    const w = world({ running: { streaming: true, speaker: true } });
    await w.files.reload();
    await w.files.write('kernel', PluginsConfig, undefined, 'plugins:\n  streaming: off\n  speaker: off\n', {
      confirmedLoosening: true,
    });
    // Another change (Speaker back on) loosens and is held, so the file has a held edit that is not about Live replies.
    const other = await w.files
      .writer()
      .write({ plugin: 'kernel', def: PluginsConfig } as never, 'plugins:\n  streaming: off\n  speaker: on\n', {
        confirmedLoosening: false,
      });
    expect(other.kind).toBe('held');
    // Live replies off is in effect already: not pending; the daemon still runs it, so a restart is what applies it.
    expect(json(await w.post({ id: 'streaming', to: 'off' }))).toMatchObject({
      outcome: 'unchanged',
      restartNeeded: true,
    });
    // Speaker on IS the held part: still pending.
    expect(json(await w.post({ id: 'speaker', to: 'on' }))).toMatchObject({ outcome: 'pending', restartNeeded: false });
  });

  test('a switch from somebody who may loosen never puts ANOTHER waiting change into effect: the text it saves over it is held', async () => {
    const w = world({ running: { streaming: false, speaker: false } });
    await w.files.reload();
    await w.files.write('kernel', PluginsConfig, undefined, 'plugins:\n  streaming: off\n  speaker: off\n', {
      confirmedLoosening: true,
    });
    // A ferret's edit turns Speaker on: held, written to the disk.
    const other = await w.files
      .writer()
      .write({ plugin: 'kernel', def: PluginsConfig } as never, 'plugins:\n  streaming: off\n  speaker: on\n', {
        confirmedLoosening: false,
      });
    expect(other.kind).toBe('held');
    // The host admin (the world's judge says mayLoosen) switches Live replies ON, reading the disk text and writing it whole.
    const answer = json(await w.post({ id: 'streaming', to: 'on' }));
    expect(answer).toMatchObject({ outcome: 'pending', restartNeeded: false });
    expect(w.files.writer().held()).toHaveLength(1);
    expect(w.files.port('kernel').file(PluginsConfig)).toMatchObject({ plugins: { speaker: 'off' } });
    expect(String(w.fs.snapshot().get(PLUGINS))).toContain('speaker: on');
  });

  test('"behind" is judged by what is written: Board on with an agenda: off line starts no Agenda', async () => {
    const w = world({ running: { board: true, agenda: false } });
    await w.files.reload();
    await w.files.write('kernel', PluginsConfig, undefined, 'work: on\nplugins:\n  agenda: off\n', {
      confirmedLoosening: true,
    });
    expect(json(await w.post({ id: 'board', to: 'on' }))).toMatchObject({
      outcome: 'unchanged',
      shown: ['board'],
      restartNeeded: false,
    });
  });

  test("Gate's refusal is the answer, and nothing is read or written", async () => {
    const w = world({ judge: () => ({ allowed: false, response: errorResponse(403, 'not yours', 'forbidden') }) });
    const answer = await w.post({ id: 'streaming', to: 'off' });
    expect([answer.status, json(answer).code]).toEqual([403, 'forbidden']);
    expect(w.fs.snapshot().has(PLUGINS)).toBe(false);
  });

  test('a plugins.yaml the person has broken is refused with the way to fix it; nothing is changed', async () => {
    const w = world();
    w.fs.seed(PLUGINS, 'plugins: [not, a, map\n');
    await w.files.reload();
    const broken = await refusal(() => w.post({ id: 'streaming', to: 'off' }));
    expect([broken.status, broken.code]).toEqual([422, 'config_invalid']);
    expect(w.fs.snapshot().get(PLUGINS)).toBe('plugins: [not, a, map\n');
  });

  test('a file that moved during the write is a 409 to try again; a file the writer refuses is a 422', async () => {
    const conflicted = world({
      writer: real => ({ ...wrap(real), write: async () => ({ kind: 'conflict' as const }) }),
    });
    const stale = await refusal(() => conflicted.post({ id: 'streaming', to: 'off' }));
    expect([stale.status, stale.code]).toEqual([409, 'config_conflict']);
    const refused = world({
      writer: real => ({
        ...wrap(real),
        write: async () => ({ kind: 'refused' as const, reason: 'schema' as const, issues: [] }),
      }),
    });
    const bad = await refusal(() => refused.post({ id: 'streaming', to: 'off' }));
    expect([bad.status, bad.code]).toEqual([422, 'config_invalid']);
  });

  test('a daemon with no plugins.yaml declared, or no writer, says so instead of guessing', async () => {
    const none = world({ writer: real => ({ ...wrap(real), declarations: () => [] }) });
    expect((await refusal(() => none.post({ id: 'streaming', to: 'off' }))).status).toBe(503);
    const nowriter = pluginSwitchRoute({
      writer: () => undefined,
      admission: () => undefined,
      home: HOME,
      binary: 'fy',
      manifests: () => MANIFESTS,
      running: () => true,
    })['POST /v1/plugins/switch'];
    const call = { request: { text: async () => '{"id":"streaming","to":"off"}' }, params: new Map() } as never;
    expect((await refusal(() => nowriter(call))).status).toBe(503);
  });
});

/** The real writer's members as plain functions, so a test can replace one. */
function wrap(real: ConfigFilesWriter): ConfigFilesWriter {
  return {
    declarations: () => real.declarations(),
    read: target => real.read(target),
    write: (target, edit, options) => real.write(target, edit, options),
    remove: (target, options) => real.remove(target, options),
    held: () => real.held(),
    confirm: id => real.confirm(id),
    discard: id => real.discard(id),
  };
}

describe('a plugin that starts off', () => {
  const inEffect = (w: ReturnType<typeof world>) => w.files.port('kernel').file(PluginsConfig)?.plugins;

  test('its first `on` line in a hand edit waits for the owner; the same line for any other plugin turns nothing on', async () => {
    const w = world({ running: { quiet: false, streaming: true } });
    w.fs.seed(`${HOME}/config/plugins.yaml`, 'plugins:\n  quiet: on\n  streaming: on\n');
    await w.files.reload();
    expect(w.files.status().held).toMatchObject([{ path: 'plugins.yaml', sentences: ['turns quiet on'] }]);
    expect(inEffect(w)).toBeUndefined();
  });

  test('a press writes its line and takes the loosening; the `off` line taken away again loosens nothing', async () => {
    const w = world({ running: { quiet: false } });
    const on = json(await w.post({ id: 'quiet', to: 'on' }));
    expect(on).toMatchObject({ outcome: 'applied', ids: ['quiet'], restartNeeded: true });
    expect(inEffect(w)).toEqual({ quiet: 'on' });
    expect(json(await w.post({ id: 'quiet', to: 'off' }))).toMatchObject({ outcome: 'applied' });
    const removed = await w.files.write('kernel', PluginsConfig, undefined, 'plugins: {}\n');
    expect(removed.kind).toBe('applied');
    expect(inEffect(w)).toEqual({});
  });

  test('a press that may not loosen is held, and its line is not in effect', async () => {
    const w = world({ judge: () => ({ allowed: true, mayLoosen: false }), running: { quiet: false } });
    expect(json(await w.post({ id: 'quiet', to: 'on' }))).toMatchObject({
      outcome: 'pending',
      changes: ['turns quiet on'],
    });
    expect(inEffect(w)?.quiet).toBeUndefined();
  });
});
