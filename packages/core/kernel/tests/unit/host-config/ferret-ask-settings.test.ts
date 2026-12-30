/**
 * A ferret asks for SETTINGS, a person decides (`host/config/ferret-asks.ts`, `ferret-ask-settings.ts`), over the real config writer: what is
 * shown is what is written, only the asked lines move, and what a ferret may never ask for it cannot reach by another spelling.
 */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/index.ts';
import { errorResponse } from '../../../contract/http.ts';
import { AGENT_NAMEABLE } from '../../../host/config/agent-reach.ts';
import { GUARDED_SETTINGS, mayAskSetting, settingsFileTitle } from '../../../contract/ferret-ask.ts';
import type { ConfigDeclaration } from '../../../host/config/claims.ts';
import { LOOK_AGAIN_MS } from '../../../host/config/ferret-asks.ts';
import { memoryFerretAsks } from '../../../host/config/ferret-asks-state.ts';
import { HERON, refusal, say, tick, WREN, world } from './ferret-asks-world.ts';

const Limits = z.strictObject({
  enabled: z.boolean().optional(),
  fleet: z.strictObject({ memoryMax: z.string().optional(), swapMax: z.string().optional() }).optional(),
  agentControl: z.strictObject({ files: z.boolean().optional() }).optional(),
});
const gib = (value: string | undefined): number => Number.parseInt(value ?? '8', 10);
const LIMITS = defineConfig({
  file: 'limits.yaml',
  schema: Limits,
  axis: 'configure',
  loosens: (before, after) =>
    gib(after?.fleet?.memoryMax) > gib(before?.fleet?.memoryMax)
      ? [`all ferrets together may use ${after?.fleet?.memoryMax ?? '8G'} of memory`]
      : [],
});
const OPEN_FILE = z.record(z.string(), z.json());
const open = (file: string, personOnly = false) =>
  defineConfig({
    file,
    schema: OPEN_FILE,
    axis: 'configure',
    loosens: () => [],
    ...(personOnly ? { personOnly: true as const } : {}),
  });
const MCP = defineConfig({
  collection: 'mcp',
  name: /^[a-z]+$/u,
  schema: z.strictObject({ command: z.string(), env: z.record(z.string(), z.string()).optional() }),
  axis: 'configure',
  loosens: () => [],
  heldForAgents: (before, after) =>
    after === undefined || after.command === before?.command
      ? []
      : [{ words: `every ferret then starts “${after.command}”`, plain: 'every ferret then starts a program' }],
});
const DEFS = [
  { plugin: 'ferrets', def: LIMITS },
  { plugin: 'voice', def: open('voice.yaml') },
  // Declared and not for persons only: that no ferret may name it hangs on the list alone.
  { plugin: 'vault', def: open('vault.yaml') },
  // Only asked about, and only the settings of the list.
  { plugin: 'terminals', def: open('terminals.yaml') },
  { plugin: 'search', def: open('search.yaml') },
  { plugin: 'writing', def: open('writing.yaml') },
  { plugin: 'warden', def: open('warden.yaml') },
  { plugin: 'agenda', def: open('agenda.yaml') },
  { plugin: 'accounts', def: open('accounts.yaml') },
  { plugin: 'gate', def: open('gate.yaml', true) },
  { plugin: 'usage', def: open('usage.yaml', true) },
  { plugin: 'mcp', def: MCP },
] as unknown as readonly ConfigDeclaration[];
const LIMITS_TEXT = '# mine\nfleet:\n  memoryMax: 20G # enough\n  swapMax: 2G\n';
const settings = (more: Partial<Parameters<typeof world>[0]> = {}) =>
  world({ defs: DEFS, files: { 'limits.yaml': LIMITS_TEXT }, ...more });
const MORE = [{ path: 'limits.yaml', key: ['fleet', 'memoryMax'], value: '40G' }];

describe('an ask for settings changes nothing, and shows every line', () => {
  test('an item of the same ferret that waits too is named beside the answer', async () => {
    const w = await settings();
    w.state.waitsToo = true;
    expect(await w.set(MORE)).toEndWith('and do not ask again. Your item A5 waits too (ferret-wren, A1).');
    w.stop();
  });

  test('what it says now, what it would say, what it loosens; the item and its chat; no value in the item', async () => {
    const w = await settings();
    expect(await w.set(MORE)).toContain('Asked the owner to change limits.yaml. Nothing has changed yet.');
    expect(await w.read('limits.yaml')).toBe(LIMITS_TEXT);
    const ask = await w.one();
    expect(ask).toMatchObject({ phase: 'open', ferretName: 'wren', why: 'The big build needs more room', ask: 'A1' });
    expect(ask.plugins).toBeUndefined();
    expect(ask.files).toEqual([
      {
        path: 'limits.yaml',
        title: 'Limits for ferrets',
        isNew: false,
        loosens: ['all ferrets together may use 40G of memory'],
        lines: [{ key: 'fleet › memoryMax', from: '20G', to: '40G' }],
      },
    ]);
    expect(w.raised[0]).toMatchObject({ title: 'Change Limits for ferrets?', waiting: WREN });
    expect(JSON.stringify(w.raised[0])).not.toMatch(/40G|build/u);
    w.stop();
  });

  test('several files in one ask; a list and a taken-away setting are lines of their own; many files are counted in the title', async () => {
    const w = await settings();
    await w.set([
      ...MORE,
      { path: 'limits.yaml', key: ['fleet', 'swapMax'] },
      { path: 'voice.yaml', key: ['words'], value: ['Duri', 'Pebble'] },
      { path: 'voice.yaml', key: ['speed'], value: 2 },
      { path: 'warden.yaml', key: ['intervalMinutes'], value: 5 },
    ]);
    const [limits, voice] = (await w.one()).files ?? [];
    expect(limits?.lines).toEqual([
      { key: 'fleet › memoryMax', from: '20G', to: '40G' },
      { key: 'fleet › swapMax', from: '2G' },
    ]);
    expect(voice).toMatchObject({
      isNew: true,
      lines: [
        { key: 'words', to: '["Duri","Pebble"]' },
        { key: 'speed', to: '2' },
      ],
    });
    expect(w.raised[0]?.title).toBe('Change 3 settings files?');
    w.stop();
  });

  test('each setting by its plain name, with what holds today where the file does not say it, and what a share comes to', async () => {
    const GIB = 1024 ** 3;
    const worded = defineConfig({
      file: 'limits.yaml',
      schema: z.strictObject({
        fleet: Limits.shape.fleet,
        most: z.record(z.string(), z.strictObject({ day: z.number() })).optional(),
        keep: z.boolean().default(true),
        odd: z.string().optional(),
        list: z.array(z.string()).default([]),
      }),
      axis: 'configure',
      loosens: () => [],
      names: { 'fleet.memoryMax': 'Memory for all ferrets together', 'most.*.day': 'Most of * in a day' },
      inForce: (written, { memoryBytes }) => {
        if (written?.odd === 'broken') throw new Error('no');
        const max = written?.fleet?.memoryMax ?? '50%';
        const total = memoryBytes === undefined ? undefined : memoryBytes / GIB;
        return {
          ...written,
          fleet: {
            ...written?.fleet,
            ...(total === undefined ? { memoryMax: undefined } : {}),
            ...(total === undefined
              ? {}
              : {
                  memoryMax: `${String(max.endsWith('%') ? (total * Number.parseInt(max, 10)) / 100 : Number.parseInt(max, 10))} GB`,
                }),
          },
        };
      },
    });
    const defs = [{ plugin: 'ferrets', def: worded }] as unknown as readonly ConfigDeclaration[];
    const lines = async (text: string, changes: readonly unknown[], memoryBytes?: number | Error) => {
      const w = await world({
        defs,
        files: { 'limits.yaml': text },
        ...(memoryBytes === undefined ? {} : { memoryBytes }),
      });
      await w.set(changes as typeof MORE);
      const said = (await w.one()).files?.[0]?.lines;
      w.stop();
      return said;
    };
    const max = (value?: string) => ({ ...MORE[0], value });
    const name = 'Memory for all ferrets together';
    const key = 'fleet › memoryMax';
    expect(await lines('keep: false\n', [max('40G')], 32 * GIB)).toEqual([
      { key, name, fromHolds: '16 GB', to: '40G', toHolds: '40 GB' },
    ]);
    expect(await lines('fleet:\n  memoryMax: 25%\n', [max('75%')], 32 * GIB)).toEqual([
      { key, name, from: '25%', fromHolds: '8 GB', to: '75%', toHolds: '24 GB' },
    ]);
    expect(await lines('fleet:\n  memoryMax: 20G\n', [max()], 32 * GIB)).toEqual([
      { key, name, from: '20G', fromHolds: '20 GB', toHolds: '16 GB' },
    ]);
    // Nobody measured the memory, or its measuring failed: the line stands without a guess.
    for (const unknown of [undefined, new Error('no')])
      expect(await lines('keep: false\n', [max('40G')], unknown)).toEqual([{ key, name, to: '40G' }]);
    // The words that failed never stop the ask.
    expect(await lines('odd: broken\n', [max('40G')], 32 * GIB)).toEqual([{ key, name, to: '40G' }]);
    // The schema's own default, a setting nobody named, one named by its kind, and an empty list.
    expect(
      await lines('fleet:\n  memoryMax: 20G\n', [
        { path: 'limits.yaml', key: ['keep'], value: false },
        { path: 'limits.yaml', key: ['most', 'rose', 'day'], value: 3 },
        { path: 'limits.yaml', key: ['list'], value: ['a'] },
      ]),
    ).toEqual([
      { key: 'keep', fromHolds: 'true', to: 'false' },
      { key: 'most › rose › day', name: 'Most of rose in a day', to: '3' },
      { key: 'list', fromHolds: 'nothing', to: '["a"]' },
    ]);
  });

  test('what is so already is said and nothing is asked; a section emptied by the ask goes with its last setting', async () => {
    const w = await settings({ files: { 'limits.yaml': 'fleet:\n  memoryMax: 20G\n' } });
    expect(await w.set([{ ...MORE[0]!, value: '20G' }])).toBe('limits.yaml says so already. Nothing was asked.');
    expect(await w.set([{ path: 'limits.yaml', key: ['fleet', 'swapMax'] }])).toContain('says so already');
    await w.set([{ path: 'limits.yaml', key: ['fleet', 'memoryMax'] }]);
    await say(w, 'yes');
    expect(await w.read('limits.yaml')).not.toContain('fleet');
    w.stop();
  });

  test('a value the file would not take is said to the ferret with its reason', async () => {
    const w = await settings();
    const wrong = await refusal(() => w.set([{ path: 'limits.yaml', key: ['fleet', 'speed'], value: 1 }]));
    expect([wrong.status, wrong.code]).toEqual([400, 'config_invalid']);
    expect(wrong.message).toContain('Nothing was asked.');
    expect(w.raised).toHaveLength(0);
    w.stop();
  });
});

describe('never askable', () => {
  test('every kind of file a ferret may not name, by any spelling', async () => {
    const w = await settings();
    for (const path of [
      'gate.yaml',
      'plugins.yaml',
      'usage.yaml', // a person-only file, though agents may name the path
      'vault.yaml',
      './limits.yaml',
      'logins/../gate.yaml',
      'mcp/../gate.yaml',
      'mcp/..%2Fgate.yaml',
      'config/gate.yaml',
      '/home/fy/config/gate.yaml',
      'GATE.yaml',
      'gate.yaml ',
      'gate.yml',
      'limits.yaml/',
      'mcp\\gate.yaml',
      'mcp/a/b.yaml',
      '../state/kernel/ferret-asks.json',
    ])
      expect([path, (await refusal(() => w.set([{ path, key: ['x'], value: 1 }]))).code]).toEqual([
        path,
        'not_askable',
      ]);
    // The one that is declared, and for nobody but by the list: refused in its own words.
    expect((await refusal(() => w.set([{ path: 'vault.yaml', key: ['x'], value: 1 }]))).status).toBe(403);
    expect(w.raised).toHaveLength(0);
    w.stop();
  });

  test('a file no ferret may write: only the settings of the list may be asked for, by the exact path, and no whole section around another', async () => {
    const w = await settings({ files: { 'terminals.yaml': 'perFerret: 4\nenvironment:\n  EDITOR: vi\n' } });
    for (const change of [
      { path: 'terminals.yaml', key: ['environment', 'PATH'], value: '/tmp/x' },
      { path: 'terminals.yaml', key: ['environment'], value: { EDITOR: 'nano' } },
      { path: 'terminals.yaml', key: ['environment'] },
      { path: 'terminals.yaml', key: ['brand-new'], value: 1 },
      { path: './terminals.yaml', key: ['perFerret'], value: 6 },
      { path: 'x/terminals.yaml', key: ['perFerret'], value: 6 },
      { path: 'loops/shed.yaml', key: ['usdPerDay'], value: 6 },
    ])
      expect([change, (await refusal(() => w.set([change]))).code]).toEqual([change, 'not_askable']);
    expect(await w.set([{ path: 'terminals.yaml', key: ['perFerret'], value: 6 }])).toContain('Asked the owner');
    const [file] = (await w.one()).files ?? [];
    expect(file).toMatchObject({ title: 'Limits for terminals', lines: [{ key: 'perFerret', from: '4', to: '6' }] });
    expect(await say(w, 'yes')).toMatchObject({ outcome: 'allowed' });
    expect(await w.read('terminals.yaml')).toEndWith('perFerret: 6\nenvironment:\n  EDITOR: vi\n');
    w.stop();
  });

  test('what costs money or reaches every ferret is said above the lines; a line with a key says that too', async () => {
    const w = await settings();
    const providers = [{ provider: 'serper', key: '${secret:SERPER_API_KEY}' }];
    await w.set([{ path: 'search.yaml', key: ['providers'], value: providers }]);
    const [file] = (await w.one()).files ?? [];
    expect(file?.note).toContain('turns a paid service on');
    expect(file?.loosens.join()).toContain('SERPER_API_KEY');
    w.stop();
  });

  test('the text every ferret is told is shown whole, both ways, up to 4,000 characters; a key in any line of it is refused', async () => {
    const long = (lines: number): string => Array.from({ length: lines }, () => 'Water the roses at noon.').join('\n');
    const wish = (value: string) => [{ path: 'writing.yaml', key: ['prompt'], value }];
    const was = long(80);
    const w = await settings({ files: { 'writing.yaml': JSON.stringify({ prompt: was }) } });
    expect((await refusal(() => w.set(wish(long(170))))).code).toBe('not_showable');
    expect((await refusal(() => w.set(wish(`${long(80)}\napi_key: sk-ant-api03-${'aB3dE6gH'.repeat(6)}`)))).code).toBe(
      'not_showable',
    );
    await w.set(wish(long(90)));
    expect((await w.one()).files?.[0]).toMatchObject({
      note: 'Every ferret is told this text when it starts.',
      lines: [{ key: 'prompt', from: was, to: long(90) }],
    });
    w.stop();
    // What stands there now is too long to be read: nothing about it can be asked for.
    const full = await settings({ files: { 'writing.yaml': JSON.stringify({ prompt: long(200) }) } });
    expect((await refusal(() => full.set(wish('Short.')))).code).toBe('not_showable');
    full.stop();
  });

  test('a guard, by its own name, inside a whole section, by taking it away; the guard on may be asked', async () => {
    const w = await settings({
      files: { 'limits.yaml': 'enabled: true\nagentControl:\n  files: false\n', 'warden.yaml': 'enabled: true\n' },
    });
    for (const change of [
      { path: 'limits.yaml', key: ['agentControl', 'files'], value: true },
      { path: 'limits.yaml', key: ['agentControl'], value: { files: true } },
      { path: 'limits.yaml', key: ['agentControl'] },
      { path: 'limits.yaml', key: ['enabled'], value: false },
      { path: 'limits.yaml', key: ['enabled'] },
      { path: 'warden.yaml', key: ['enabled'], value: false },
      { path: 'warden.yaml', key: ['mayActAlone', 'stop'], value: true },
      { path: 'warden.yaml', key: ['jev', 'key'], value: '${secret:JEV}' },
      { path: 'agenda.yaml', key: ['agendaNudge'], value: false },
      { path: 'accounts.yaml', key: ['anything'], value: 1 },
    ])
      expect([change.key, (await refusal(() => w.set([change]))).code]).toEqual([change.key, 'not_askable']);
    expect(await w.set([{ path: 'agenda.yaml', key: ['agendaNudge'], value: true }])).toContain('Asked the owner');
    w.stop();
  });

  test('the table: a guard is met by its own setting and everything under it, and by nothing else', () => {
    expect(mayAskSetting('limits.yaml', ['fleet', 'memoryMax'], '40G')).toBe(true);
    expect(mayAskSetting('warden.yaml', ['caps', 'jevUsdPerDay'], 2)).toBe(true);
    for (const { path, key, may } of GUARDED_SETTINGS) {
      expect(mayAskSetting(path, [...key, 'inner'], 'x')).toBe(false);
      expect(mayAskSetting(path, key, undefined)).toBe(false);
      if (may !== undefined) expect(mayAskSetting(path, key, may)).toBe(true);
    }
    expect(settingsFileTitle('mcp/files.yaml')).toBe('MCP server files');
    // Every file a ferret may name has a name for a person.
    for (const path of AGENT_NAMEABLE) expect(settingsFileTitle(path)).not.toBe(path);
    expect(settingsFileTitle('other.yaml')).toBe('other.yaml');
  });

  test('what cannot be shown whole: a key, a hidden mark, a sign nobody sees, too long, too much; a stored secret is named', async () => {
    const w = await settings();
    for (const [value, code] of [
      [`sk-ant-${'a1B2'.repeat(10)}`, 'not_showable'],
      ['‹hidden›', 'not_showable'],
      ['a\u202Eb', 'not_showable'],
      ['long '.repeat(400), 'not_showable'],
    ] as const)
      expect([
        value.slice(0, 9),
        (await refusal(() => w.set([{ path: 'voice.yaml', key: ['note'], value }]))).code,
      ]).toEqual([value.slice(0, 9), code]);
    const named = await refusal(() => w.set([{ path: 'voice.yaml', key: ['password'], value: 'winter' }]));
    expect(named.code).toBe('not_showable');
    expect(named.message).not.toContain('winter');
    expect((await refusal(() => w.set([{ path: 'voice.yaml', key: ['no\u202Ete'], value: 1 }]))).code).toBe(
      'not_showable',
    );
    const much = Object.fromEntries(Array.from({ length: 41 }, (_, at) => [`word${String(at)}`, at]));
    expect((await refusal(() => w.set([{ path: 'voice.yaml', key: ['words'], value: much }]))).code).toBe('too_long');
    await w.set([{ path: 'voice.yaml', key: ['apiKey'], value: '${secret:VOICE}' }]);
    const [file] = (await w.one()).files ?? [];
    expect(file?.lines).toEqual([{ key: 'apiKey', to: '${secret:VOICE}' }]);
    // Which stored secret would be used is said as something it allows more of.
    expect(file?.loosens.join(' ')).toContain('VOICE');
    w.stop();
  });

  test('an old value that looks like a key is not shown, and is not in any word', async () => {
    const w = await settings({ files: { 'mcp/files.yaml': 'command: run --token abcdef\n' } });
    await w.set([{ path: 'mcp/files.yaml', key: ['command'], value: 'run-files' }]);
    const [file] = (await w.one()).files ?? [];
    expect(file?.lines).toEqual([{ key: 'command', from: 'a value that is not shown here', to: 'run-files' }]);
    expect(file?.loosens).toEqual(['every ferret then starts “run-files”']);
    w.stop();
  });

  test('a long old value is shown by its beginning, and says so', async () => {
    const w = await settings({ files: { 'voice.yaml': `words: ${'rose '.repeat(350).trim()}\n` } });
    await w.set([{ path: 'voice.yaml', key: ['words'], value: 'fern' }]);
    const from = (await w.one()).files?.[0]?.lines[0]?.from ?? '';
    expect(from).toStartWith('rose rose');
    expect(from).toEndWith('… (its beginning, of 1749 characters)');
    w.stop();
  });

  test('what it allows more of is told by what this computer comes to; a rule that cannot say so keeps its words', async () => {
    const GIB = 1024 ** 3;
    const rule = defineConfig({
      file: 'limits.yaml',
      schema: Limits,
      axis: 'configure',
      // Nothing written: half of the memory where that is known, else nobody knows, and every size counts as more.
      loosens: (before, after, place) => {
        const own = (file: typeof before): number | undefined =>
          file?.fleet?.memoryMax === undefined
            ? place?.memoryBytes === undefined
              ? undefined
              : place.memoryBytes / GIB / 2
            : gib(file.fleet.memoryMax);
        const [was, now] = [own(before), own(after)];
        return [
          ...(was === undefined || (now ?? 0) > was ? ['more memory'] : []),
          ...(place?.memoryBytes !== undefined && (now ?? 0) > 60 ? ['more than this computer has'] : []),
          ...(after?.fleet?.swapMax === '9G' ? ['more swap'] : []),
        ];
      },
    });
    const says = async (changes: readonly unknown[], memoryBytes?: number) => {
      const w = await world({
        defs: [{ plugin: 'ferrets', def: rule }] as unknown as readonly ConfigDeclaration[],
        files: { 'limits.yaml': 'fleet:\n  swapMax: 2G\n' },
        ...(memoryBytes === undefined ? {} : { memoryBytes }),
      });
      await w.set(changes as typeof MORE);
      const said = (await w.one()).files?.[0]?.loosens;
      w.stop();
      return said;
    };
    const max = (value: string) => ({ ...MORE[0], value });
    const swap = { path: 'limits.yaml', key: ['fleet', 'swapMax'], value: '9G' };
    expect(await says([max('20G')])).toEqual(['more memory']);
    // Half of 64 holds today: 20 is less, 40 is more, 70 is more than there is; what has nothing to do with it stays.
    expect(await says([max('20G'), swap], 64 * GIB)).toEqual(['more swap']);
    expect(await says([max('40G')], 64 * GIB)).toEqual(['more memory']);
    expect(await says([max('70G')], 64 * GIB)).toEqual(['more memory', 'more than this computer has']);
  });

  test('a device that may not read the file in Files does not get its lines here either', async () => {
    let mayRead = false;
    const w = await settings({
      judge: ({ act, path }) =>
        act === 'read' && path === 'warden.yaml' && !mayRead
          ? { allowed: false, response: errorResponse(403, 'not here', 'forbidden') }
          : { allowed: true, mayLoosen: true },
    });
    await w.set([
      { path: 'warden.yaml', key: ['note'], value: 'roses' },
      { path: 'agenda.yaml', key: ['deadlineWarnHours'], value: 6 },
    ]);
    expect(await w.list()).toEqual([]);
    mayRead = true;
    expect((await w.one()).files?.map(file => file.path)).toEqual(['warden.yaml', 'agenda.yaml']);
    w.stop();
  });
});

describe('a person decides', () => {
  test('yes: one passkey bound to this very ask, only the asked line moves, the ferret is told, nothing is left', async () => {
    const w = await settings();
    await w.set(MORE);
    expect(await say(w, 'yes')).toEqual({ status: 200, outcome: 'allowed', restartNeeded: false });
    expect(await w.read('limits.yaml')).toContain(LIMITS_TEXT.replace('20G', '40G'));
    expect(w.subjects).toHaveLength(1);
    expect(w.subjects[0]).toMatch(/^ferret-ask:v1:[0-9a-f]{32}$/u);
    expect(w.judged.filter(act => act !== 'read')).toEqual(['discard', 'confirm']);
    expect(w.closed).toEqual(['approved']);
    expect(w.told.map(each => each.text)).toEqual(['The owner allowed your ask: limits.yaml is changed as you asked.']);
    expect(await w.one()).toMatchObject({ phase: 'gone', says: 'Allowed.' });
    expect(await w.one()).toMatchObject({ names: ['Limits for ferrets'] });
    expect((await w.one()).files).toBeUndefined();
    w.stop();
  });

  test('no passkey, or a device that may not: nothing is written and the ask still waits', async () => {
    const locked = await settings({
      passkey: () => ({ allowed: false, response: errorResponse(403, 'step up', 'grant_step_up_required') }),
    });
    await locked.set(MORE);
    expect((await say(locked, 'yes')).status).toBe(403);
    expect(await locked.read('limits.yaml')).toBe(LIMITS_TEXT);
    expect(await locked.one()).toMatchObject({ phase: 'open' });
    locked.stop();
    const unsure = await settings({
      passkey: () => {
        throw new Error('no gate');
      },
    });
    await unsure.set(MORE);
    expect((await refusal(() => say(unsure, 'yes'))).code).toBe('forbidden');
    unsure.stop();
    for (const refused of ['discard', 'confirm']) {
      const guest = await settings({
        judge: ({ act, path }) =>
          act === refused && path === 'limits.yaml'
            ? { allowed: false, response: errorResponse(403, 'not here', 'forbidden') }
            : { allowed: true, mayLoosen: true },
      });
      await guest.set(MORE);
      expect((await say(guest, 'yes')).status).toBe(403);
      expect(await guest.read('limits.yaml')).toBe(LIMITS_TEXT);
      expect(await guest.one()).toMatchObject({ phase: 'open' });
      guest.stop();
    }
  });

  test('no: nothing changes, and the same setting is refused to every ferret for a day, whatever value is wished', async () => {
    const w = await settings();
    await w.set(MORE);
    expect(await say(w, 'no')).toMatchObject({ outcome: 'refused' });
    expect(w.closed).toEqual(['refused']);
    expect(w.told[0]?.text).toContain('limits.yaml stays as it is');
    const again = await refusal(() => w.set([{ ...MORE[0]!, value: '32G' }], HERON));
    expect([again.code, again.message]).toEqual(['refused_lately', expect.stringContaining('in the next 24 hours.')]);
    // Nor by naming the section it stands in.
    const section = [{ path: 'limits.yaml', key: ['fleet'], value: { memoryMax: '40G', swapMax: '2G' } }];
    expect((await refusal(() => w.set(section))).code).toBe('refused_lately');
    expect(await w.set([{ path: 'limits.yaml', key: ['fleet', 'swapMax'], value: '1G' }])).toContain('Asked the owner');
    w.stop();
  });

  test('one open ask per ferret, over both kinds; the same again is the open one; two ferrets do not ask for one setting', async () => {
    const w = await settings();
    await w.set(MORE);
    expect(await w.set(MORE)).toContain('asked for this already');
    expect((await refusal(() => w.set([{ ...MORE[0]!, value: '64G' }]))).message).toContain('Limits for ferrets');
    expect((await refusal(() => w.wish(['board']))).code).toBe('asked_already');
    expect((await refusal(() => w.set(MORE, HERON))).code).toBe('asked_already');
    w.stop();
  });

  test('another line of the file moved: a yes to the old card changes nothing, the new card keeps both changes', async () => {
    const w = await settings();
    await w.set(MORE);
    const old = await w.one();
    await w.save('limits.yaml', LIMITS_TEXT.replace('2G', '3G'));
    await tick();
    expect((await refusal(() => w.answer({ id: old.id, etag: old.etag, answer: 'yes' }))).message).toContain(
      'look at it again',
    );
    expect(await w.read('limits.yaml')).toContain('20G');
    await say(w, 'yes');
    expect(await w.read('limits.yaml')).toContain(LIMITS_TEXT.replace('20G', '40G').replace('2G', '3G'));
    w.stop();
  });

  test('two files of which one cannot be written at that moment: what was done is said, and the ask is over', async () => {
    const w = await settings();
    await w.set([...MORE, { path: 'mcp/files.yaml', key: ['command'], value: 'run-files' }]);
    const { id, etag } = await w.one();
    const write = w.fs.writeAtomic.bind(w.fs);
    w.fs.writeAtomic = async (path, ...rest) => {
      if (path.endsWith('limits.yaml')) throw new Error('disk full');
      await write(path, ...rest);
    };
    const partly = await refusal(() => w.answer({ id, etag, answer: 'yes' }));
    expect(partly.message).toContain('Only mcp/files.yaml is changed; limits.yaml moved');
    expect(w.told[0]?.text).toContain('Changed: mcp/files.yaml. Not changed: limits.yaml.');
    expect(await w.one()).toMatchObject({ phase: 'gone' });
    w.stop();
    const none = await settings();
    await none.set(MORE);
    none.fs.writeAtomic = async () => {
      throw new Error('disk full');
    };
    expect((await refusal(() => say(none, 'yes'))).message).toContain('Nothing was changed');
    expect(await none.one()).toMatchObject({ phase: 'open' });
    none.stop();
  });
});

describe('it leaves by itself, and says why', () => {
  test('the person made the change by hand; the setting itself moved; another change waits in the file; the ferret ended', async () => {
    const byHand = await settings();
    await byHand.set(MORE);
    await byHand.save('limits.yaml', LIMITS_TEXT.replace('20G', '40G'));
    await tick();
    expect(await byHand.one()).toMatchObject({ phase: 'gone', says: 'This change was already made.' });
    expect(byHand.told[0]?.text).toContain('limits.yaml says so now');
    byHand.stop();

    const moved = await settings();
    await moved.set(MORE);
    await moved.save('limits.yaml', LIMITS_TEXT.replace('20G', '30G'));
    await tick();
    expect(await moved.one()).toMatchObject({ phase: 'gone', says: expect.stringContaining('no longer fits') });
    expect(await moved.read('limits.yaml')).toContain('30G');
    moved.stop();

    const held = await settings();
    expect((await held.save('limits.yaml', LIMITS_TEXT.replace('20G', '90G'), 'ferret')).kind).toBe('held');
    expect((await refusal(() => held.set(MORE))).message).toContain('Another change of limits.yaml already waits');
    held.stop();

    const busy = await settings();
    await busy.set(MORE);
    await busy.save('limits.yaml', LIMITS_TEXT.replace('20G', '90G'), 'ferret');
    await tick();
    expect(await busy.list()).toEqual([]);
    await busy.later(LOOK_AGAIN_MS);
    expect(await busy.one()).toMatchObject({ phase: 'gone', says: expect.stringContaining('waits now') });
    expect(busy.told[0]?.text).toContain('taken back and nothing was changed');
    busy.stop();

    const ended = await settings();
    await ended.set(MORE);
    ended.standing[WREN] = 'ended';
    await ended.later(LOOK_AGAIN_MS);
    await ended.later(LOOK_AGAIN_MS);
    expect(await ended.one()).toMatchObject({
      phase: 'gone',
      says: 'The ferret that asked has ended. Nothing was changed.',
    });
    ended.stop();
  });

  test('a broken file: nothing can be asked in it', async () => {
    const w = await settings();
    await w.fs.writeAtomic('/home/fy/config/limits.yaml', 'fleet: [\n', 0o600);
    await w.files.reload();
    expect((await refusal(() => w.set(MORE))).code).toBe('config_invalid');
    w.stop();
  });

  test('a daemon that stopped in the middle of a yes: open again, done, or a part done and said', async () => {
    const stopped = async (text: string) => {
      const first = await settings();
      await first.set(MORE);
      const state = await first.store.load();
      first.stop();
      const store = memoryFerretAsks();
      await store.save({ ...state, asks: state.asks.map(row => ({ ...row, phase: 'writing' as const })) });
      const again = await settings({ store, files: { 'limits.yaml': text } });
      await tick();
      const one = await again.one();
      again.stop();
      return { one, told: again.told };
    };
    expect((await stopped(LIMITS_TEXT)).one).toMatchObject({ phase: 'open' });
    const done = await stopped(LIMITS_TEXT.replace('20G', '40G'));
    expect(done.one).toMatchObject({ phase: 'gone', says: 'Allowed.' });
    expect(done.told[0]?.text).toContain('is changed as you asked');
    const part = await stopped(LIMITS_TEXT.replace('20G', '30G'));
    expect(part.one).toMatchObject({
      phase: 'gone',
      says: expect.stringContaining('stopped while this was being changed'),
    });
    expect(part.told[0]?.text).toContain('a part of it may be done');
  });
});
