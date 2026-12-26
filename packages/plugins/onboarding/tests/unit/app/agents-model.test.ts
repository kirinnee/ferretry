/**
 * "Which AI tools should your ferrets use?": the pick as data. Others -> provider -> harness is read from the CATALOG rows (no provider is
 * named in the code), the pick flattens to the segments the run walks (Claude, then Codex), and the flow hides the pages of every
 * segment left out without recording anything.
 */
import { describe, expect, test } from 'bun:test';
import {
  defaultPick,
  type Harness,
  hostToolsOf,
  installTargets,
  isEmptyPick,
  listedHarnesses,
  memoryOfPick,
  pickFromMemory,
  type Pick,
  PresetCatalogSchema,
  providersOf,
  resolvedPick,
  rowFacts,
  segmentsOf,
  statusLine,
  withHarness,
  withProvider,
  withTicked,
  withTickedKeys,
} from '../../../app/features/agents/agents-model.ts';
import { signsInHere } from '../../../app/features/sign-in/sign-in-model.ts';
import { EMPTY_LEDGER, flattenFlow, type PairedDaemon } from '../../../app/lib/index.ts';
import { ProviderPresetCatalogSchema } from '@ferretry/plugin-logins/contract';
import { REAL_PROVIDER_PRESET_CATALOG as realCatalog } from '@ferretry/plugin-logins/contract/testing';
import {
  advance,
  answeredBefore,
  applyPicked,
  clearNotNeeded,
  markNotNeeded,
  pagesOf,
  pickedOf,
  startRun,
} from '../../../app/features/setup-flow/flow-model.ts';

/** The harnesses installed on the machine, as the daemon's registry states them. */
const HARNESSES: readonly Harness[] = [
  { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } },
  { key: 'codex', label: 'Codex', install: { found: false, reason: 'Codex is not installed' } },
];
const DEFAULT_PICK = defaultPick(HARNESSES);

const yes = { available: true } as const;
const no = { available: false, reason: 'not yet' } as const;
const row = (id: string, label: string, halves: readonly (readonly [string, boolean])[], offered = true) => ({
  id,
  label,
  offered: offered ? yes : no,
  halves: halves.map(([harness, on]) => ({ harness, offered: on ? yes : no })),
});

/** A catalog with names the code has never heard of: the list can only come from the data. */
const catalog = PresetCatalogSchema.parse({
  presets: [
    row('alpha-ai', 'Alpha AI', [['claude-code', true]]),
    row('beta-ai', 'Beta AI', [
      ['codex', true],
      ['claude-code', true],
    ]),
    row('gamma-ai', 'Gamma AI', [['codex', false]]),
    row('delta-ai', 'Delta AI', [['gemini', true]]),
    row('eps-ai', 'Eps AI', [['claude-code', true]], false),
    row('alpha-ai', 'Alpha AI again', [['claude-code', true]]),
  ],
});

describe('Others: the provider list and the harness choice come from the catalog', () => {
  const providers = providersOf(catalog, HARNESSES);

  test('lists only offered providers a supported harness can run, once each, in catalog order', () => {
    expect(providers.map(provider => provider.id)).toEqual(['alpha-ai', 'beta-ai']);
  });

  test('"Which harness runs it?" offers only supported harnesses with an offered half, Claude before Codex', () => {
    expect(providers.map(provider => provider.harnesses)).toEqual([['claude-code'], ['claude-code', 'codex']]);
  });

  test('ticking a provider picks its first harness; the choice is limited to the ones it offers', () => {
    const beta = providers[1]!;
    let pick = withProvider(DEFAULT_PICK, beta, true);
    expect(pick.others).toEqual({ 'beta-ai': 'claude-code' });
    pick = withHarness(pick, beta, 'codex');
    expect(pick.others).toEqual({ 'beta-ai': 'codex' });
    expect(withHarness(pick, beta, 'gemini')).toBe(pick);
    expect(withHarness(DEFAULT_PICK, beta, 'codex')).toBe(DEFAULT_PICK);
    expect(withProvider(pick, beta, false).others).toEqual({});
  });
});

describe('the pick flattens to the segments the run walks', () => {
  const providers = providersOf(catalog, HARNESSES);
  const flat = (pick: Pick) => segmentsOf(pick, providers, HARNESSES);
  const none: Pick = { ticked: [], others: {} };

  test('Claude only (the default)', () => {
    expect(flat(DEFAULT_PICK)).toEqual({ on: ['claude-code'], off: ['codex'] });
  });
  test('Codex only', () => {
    expect(flat({ ...none, ticked: ['codex'] })).toEqual({ on: ['codex'], off: ['claude-code'] });
  });
  test('both, always Claude then Codex', () => {
    expect(flat({ ...none, ticked: ['codex', 'claude-code'] })).toEqual({ on: ['claude-code', 'codex'], off: [] });
  });
  test('neither', () => {
    expect(flat(none)).toEqual({ on: [], off: ['claude-code', 'codex'] });
  });
  test('an Others provider run by Codex walks the Codex segment', () => {
    expect(flat({ ...none, others: { 'beta-ai': 'codex' } })).toEqual({ on: ['codex'], off: ['claude-code'] });
  });
  test('Claude plus an Others provider run by Codex walks both', () => {
    expect(flat({ ...DEFAULT_PICK, others: { 'beta-ai': 'codex' } }).on).toEqual(['claude-code', 'codex']);
  });
  test('an Others choice the provider does not offer, or one the catalog dropped, walks nothing', () => {
    expect(flat({ ...none, others: { 'alpha-ai': 'codex', 'gone-ai': 'claude-code' } }).on).toEqual([]);
  });
});

describe('the flow hides the unpicked segments and records nothing', () => {
  const step = (plugin: string, id: string, order: number) => ({
    plugin,
    id,
    title: id,
    order,
    side: 'daemon' as const,
    stepHost: true as const,
    state: 'pending' as const,
    group: plugin,
  });
  const daemon: PairedDaemon = {
    id: 'fy_daemon_a',
    name: 'Studio',
    harnesses: HARNESSES,
    steps: [
      step('onboarding', 'agents', 2),
      step('onboarding', 'name', 5),
      step('claude-code', 'installed', 20),
      step('claude-code', 'sign-in', 21),
      step('codex', 'installed', 40),
      step('codex', 'sign-in', 41),
      step('runtimes', 'start', 10),
    ],
  };
  const pages = pagesOf(
    flattenFlow({ journey: 'first-time', target: daemon.id, daemons: [daemon], ledger: EMPTY_LEDGER }),
  );
  const run = startRun(pages, new Set());
  const walk = (state: ReturnType<typeof startRun>): string[] => {
    const seen: string[] = [state.at];
    let at = state;
    for (let guard = 0; guard < 20 && at.at !== 'end'; guard += 1) {
      at = advance(at, pages, new Set());
      seen.push(at.at);
    }
    return seen;
  };

  test('the picker is the first page of the run', () => {
    expect(run.at).toBe('onboarding.agents');
  });

  test('Claude only: the Codex pages are never landed on', () => {
    const state = applyPicked(run, pages, { on: ['claude-code'], off: ['codex'] });
    expect(walk(state)).toEqual([
      'onboarding.agents',
      'onboarding.name',
      'runtimes.start',
      'claude-code.installed',
      'claude-code.sign-in',
      'end',
    ]);
  });

  test('Codex only: the Claude pages are never landed on', () => {
    const state = applyPicked(run, pages, { on: ['codex'], off: ['claude-code'] });
    expect(walk(state).filter(key => key.startsWith('claude-code'))).toEqual([]);
    expect(walk(state)).toContain('codex.sign-in');
  });

  test('both: every page is asked', () => {
    const state = applyPicked(run, pages, { on: ['claude-code', 'codex'], off: [] });
    expect(walk(state)).toHaveLength(8);
  });

  test('changing the pick brings a segment back, and leaves the machine nothing to record', () => {
    const claudeOnly = applyPicked(run, pages, { on: ['claude-code'], off: ['codex'] });
    expect([...claudeOnly.notNeeded].sort()).toEqual(['codex.installed', 'codex.sign-in']);
    const both = applyPicked(claudeOnly, pages, { on: ['claude-code', 'codex'], off: [] });
    expect(both.notNeeded.size).toBe(0);
    expect(applyPicked(both, pages, { on: ['claude-code', 'codex'], off: [] })).toBe(both);
  });

  test('a later page of the same plugin leaving its own memory does not bring an unpicked page back', () => {
    const claudeOnly = applyPicked(run, pages, { on: ['claude-code'], off: ['codex'] });
    const moved = { ...claudeOnly, at: 'claude-code.installed' };
    expect(clearNotNeeded(moved, pages, 'claude-code').notNeeded.has('codex.sign-in')).toBe(true);
    expect(markNotNeeded(claudeOnly, pages, new Set(), 'codex.sign-in')).toBe(claudeOnly);
  });

  test('the picker memory is read back as the pick, and absent memory picks nothing', () => {
    const memory = memoryOfPick(DEFAULT_PICK, providersOf(catalog, HARNESSES), HARNESSES);
    expect(pickedOf(memory)).toEqual({ on: ['claude-code'], off: ['codex'] });
    const nothing: Pick = { ticked: [], others: {} };
    expect(pickedOf(memoryOfPick(nothing, providersOf(catalog, HARNESSES), HARNESSES))).toEqual({
      on: [],
      off: ['claude-code', 'codex'],
    });
    expect(pickedOf({})).toBeUndefined();
  });

  test('Back to the page shows what was ticked, not the default; a missing or broken memory is the default', () => {
    const providers = providersOf(catalog, HARNESSES);
    const ticked: Pick = { ticked: ['codex'], others: { 'beta-ai': 'codex' } };
    expect(pickFromMemory(memoryOfPick(ticked, providers, HARNESSES), HARNESSES)).toEqual(ticked);
    expect(pickFromMemory({}, HARNESSES)).toEqual(DEFAULT_PICK);
    expect(pickFromMemory({ agentsPick: 'not json' }, HARNESSES)).toEqual(DEFAULT_PICK);
    expect(pickFromMemory({ agentsPick: '{"claude":1}' }, HARNESSES)).toEqual(DEFAULT_PICK);
  });
});

/**
 * The REAL catalog: Logins' `REAL_PROVIDER_PRESET_CATALOG` is `ProviderPresetService.catalog()` over the shipped built-in presets,
 * whole, and Logins' own test (`real-presets.test.ts`) turns red when a shipped preset changes without it. It names a harness the way the wire does
 * (`claude-code`), which a hand-made catalog once got wrong without any test noticing.
 */
describe('the provider list over the real catalog', () => {
  const real = providersOf(PresetCatalogSchema.parse(realCatalog), HARNESSES);

  test('the fixture is the Logins wire shape, whole', () => {
    expect(ProviderPresetCatalogSchema.safeParse(realCatalog).success).toBe(true);
  });
  const harnessesOf = (id: string): readonly string[] | undefined =>
    real.find(provider => provider.id === id)?.harnesses;

  test('GLM (Z.ai) is offered, run by Claude Code', () => {
    expect(harnessesOf('zai-glm')).toEqual(['claude-code']);
  });
  test('Kimi, MiniMax and DeepSeek offer Claude Code AND Codex, Claude Code first', () => {
    for (const id of ['kimi', 'minimax', 'deepseek']) expect(harnessesOf(id)).toEqual(['claude-code', 'codex']);
  });
  test('a Codex-only provider is offered for Codex alone', () => {
    expect(harnessesOf('openai-api-key')).toEqual(['codex']);
  });
  test('a provider only one other tool spends (a GitHub Copilot token) is offered when that tool is installed, never for Codex', () => {
    expect(harnessesOf('github-copilot-api-key')).toBeUndefined();
    const withCopilot = providersOf(PresetCatalogSchema.parse(realCatalog), [
      ...HARNESSES,
      { key: 'copilot', label: 'GitHub Copilot' },
    ]);
    expect(withCopilot.find(provider => provider.id === 'github-copilot-api-key')?.harnesses).toEqual(['copilot']);
  });
  test('GLM (Z.ai) is also offered for OpenCode and GitHub Copilot when installed, and for neither when they are not', () => {
    const catalog = PresetCatalogSchema.parse(realCatalog);
    const offered = (installed: readonly { key: string; label: string }[]) =>
      providersOf(catalog, [...HARNESSES, ...installed]).find(provider => provider.id === 'zai-glm')?.harnesses;
    expect(offered([])).toEqual(['claude-code']);
    expect(offered([{ key: 'opencode', label: 'OpenCode' }])).toEqual(['claude-code', 'opencode']);
    expect(offered([{ key: 'copilot', label: 'GitHub Copilot' }])).toEqual(['claude-code', 'copilot']);
    expect(
      offered([
        { key: 'copilot', label: 'GitHub Copilot' },
        { key: 'opencode', label: 'OpenCode' },
      ]),
    ).toEqual(['claude-code', 'opencode', 'copilot']);
  });
  test('a provider only Kiro spends (a Kiro API key) is offered when Kiro is installed, never for Codex', () => {
    expect(harnessesOf('kiro-api-key')).toBeUndefined();
    const withKiro = providersOf(PresetCatalogSchema.parse(realCatalog), [
      ...HARNESSES,
      { key: 'kiro', label: 'Kiro' },
    ]);
    expect(withKiro.find(provider => provider.id === 'kiro-api-key')?.harnesses).toEqual(['kiro']);
  });
  test('every harness any offered half names is one the page can run (none is silently dropped)', () => {
    const named = new Set(realCatalog.presets.flatMap(row => row.halves.map(half => half.harness)));
    // dsh is one more half of DeepSeek's (it spends the same key), so the picker offers DeepSeek for it once it is installed.
    expect([...named].sort()).toEqual(['claude-code', 'codex', 'copilot', 'dsh', 'kiro', 'opencode']);
    const installed = [
      ...HARNESSES,
      { key: 'copilot', label: 'GitHub Copilot' },
      { key: 'dsh', label: 'DeepSeek dsh' },
      { key: 'kiro', label: 'Kiro' },
      { key: 'opencode', label: 'OpenCode' },
    ];
    const all = providersOf(PresetCatalogSchema.parse(realCatalog), installed);
    for (const row of realCatalog.presets) expect(all.some(provider => provider.id === row.id)).toBe(true);
  });
});

describe('an empty pick', () => {
  const providers = providersOf(catalog, HARNESSES);
  test('walks no harness; any ticked AI is not empty', () => {
    expect(isEmptyPick({ ticked: [], others: {} }, providers, HARNESSES)).toBe(true);
    expect(isEmptyPick(DEFAULT_PICK, providers, HARNESSES)).toBe(false);
    expect(isEmptyPick({ ticked: [], others: { 'beta-ai': 'codex' } }, providers, HARNESSES)).toBe(false);
  });
});

describe('answers the picker already sees', () => {
  const step = (plugin: string, id: string, order: number, state: 'pending' | 'done' | 'found') => ({
    plugin,
    id,
    title: id,
    order,
    side: 'daemon' as const,
    stepHost: true as const,
    state,
    group: plugin,
  });
  const make = (
    states: readonly ['pending' | 'done' | 'found', 'pending' | 'done' | 'found', 'pending' | 'done' | 'found'],
  ) => {
    const daemon: PairedDaemon = {
      id: 'fy_daemon_a',
      name: 'Studio',
      steps: [
        step('onboarding', 'agents', 2, states[0]),
        step('claude-code', 'installed', 20, states[1]),
        step('codex', 'installed', 40, states[2]),
      ],
    };
    return pagesOf(flattenFlow({ journey: 'first-time', target: daemon.id, daemons: [daemon], ledger: EMPTY_LEDGER }));
  };

  test('the picker is asked again while a harness page is still unanswered (the pick itself is never stored)', () => {
    expect(answeredBefore(make(['done', 'pending', 'done']), new Set(), HARNESSES).has('onboarding.agents')).toBe(
      false,
    );
  });
  test('and stays answered once every harness page is', () => {
    expect(answeredBefore(make(['done', 'found', 'done']), new Set(), HARNESSES).has('onboarding.agents')).toBe(true);
  });
  test('an answered page of a segment left out is passed over, never marked: no mark means nothing is told to the machine', () => {
    const pages = make(['pending', 'found', 'pending']);
    const answered = answeredBefore(pages, new Set(), HARNESSES);
    const state = applyPicked(startRun(pages, answered), pages, { on: ['codex'], off: ['claude-code'] }, answered);
    expect([...state.notNeeded]).toEqual([]);
    expect([...state.aside]).toEqual(['claude-code.installed']);
    // Picked again, it is no longer set aside.
    expect(applyPicked(state, pages, { on: ['claude-code', 'codex'], off: [] }, answered).aside.size).toBe(0);
  });
  test('without the answered set an unanswered page is marked as before', () => {
    const pages = make(['pending', 'pending', 'pending']);
    const state = applyPicked(startRun(pages, new Set()), pages, { on: ['codex'], off: ['claude-code'] });
    expect([...state.notNeeded]).toEqual(['claude-code.installed']);
  });
});

describe("the tick rule: ticked iff installed, from the daemon's own install fact", () => {
  const found = (key: string): Harness => ({ key, label: key, install: { found: true, version: '1.0.0' } });
  const missing = (key: string): Harness => ({ key, label: key, install: { found: false, reason: 'not here' } });
  const checking = (key: string): Harness => ({ key, label: key });

  test('every installed tool is ticked, in the order the run walks them', () => {
    expect(defaultPick([missing('codex'), found('fake-third'), found('claude-code')]).ticked).toEqual([
      'claude-code',
      'fake-third',
    ]);
  });
  test('a tool still being checked, or not installed, is ticked by nothing', () => {
    expect(defaultPick([checking('claude-code'), missing('codex')]).ticked).toEqual([]);
  });
  test('the ticks follow a late fact until the person chooses: the memory of an empty pick never freezes them out', () => {
    const early = [checking('claude-code'), checking('codex')];
    const late = [found('claude-code'), checking('codex')];
    const remembered = pickFromMemory(memoryOfPick(resolvedPick(defaultPick(early), early), [], early), late);
    expect(resolvedPick(remembered, late).ticked).toEqual(['claude-code']);
    const chosen = withTicked(resolvedPick(remembered, late), 'claude-code', false);
    expect(resolvedPick(chosen, [found('claude-code'), found('codex')]).ticked).toEqual([]);
  });
});

describe('what each row says: one fact, never a package manager', () => {
  const host = (stage: 'not-installed' | 'needs-sign-in' | 'ready', install: unknown = null) => ({
    stage,
    install: install as never,
  });
  test('every tool row says in one plain line how it gets its login: an account, a key, or on this machine', () => {
    const found = { found: true as const, version: '1.0.0' };
    const way = (tool: Harness) => rowFacts({ ...tool, install: found }, undefined, false).value;
    expect(way({ key: 'claude-code', label: 'Claude Code', accepts: ['anthropic', 'api-key'] })).toBe(
      'Installed 1.0.0 · Signs in with your Claude account, or uses an API key',
    );
    expect(way({ key: 'copilot', label: 'GitHub Copilot', accepts: ['api-key'] })).toBe(
      'Installed 1.0.0 · Uses an API key you add',
    );
    expect(way({ key: 'antigravity', label: 'Antigravity', accepts: [], signIn: 'machine' })).toBe(
      'Installed 1.0.0 · Signs in on this machine, with its own program',
    );
  });
  test('no fact yet reads "Checking…" and carries no pill', () => {
    expect(rowFacts({ key: 'x', label: 'X' }, undefined, false)).toEqual({ value: 'Checking…', disabled: false });
  });
  test('an installed tool names its version, and says signed in when the scan knows', () => {
    const tool: Harness = { key: 'x', label: 'X', install: { found: true, version: '3.2.1' } };
    expect(rowFacts(tool, undefined, false).value).toBe('Installed 3.2.1 · Uses a login you add');
    expect(rowFacts(tool, host('ready'), false)).toMatchObject({
      status: 'ready',
      value: 'Installed 3.2.1 · signed in',
    });
    expect(rowFacts({ ...tool, accepts: ['openai', 'api-key'] }, host('needs-sign-in'), false)).toMatchObject({
      status: 'needs-sign-in',
      value: 'Installed 3.2.1 · Signs in with your ChatGPT account, or uses an API key',
    });
  });
  test('a tool Ferretry installs says "we install it", and "(pinned)" only from the plan\'s pinned fact; npm is never said', () => {
    const tool: Harness = {
      key: 'x',
      label: 'X',
      accepts: ['api-key'],
      install: { found: false, reason: 'npm i -g x' },
    };
    const manager = rowFacts(tool, host('not-installed', { kind: 'runnable', command: 'npm install -g x' }), false);
    expect(manager.value).toBe('Installs with npm install -g x · Uses an API key you add');
    const pinned = rowFacts(
      tool,
      host('not-installed', { kind: 'runnable', command: 'npm download x', pinned: true }),
      false,
    );
    expect(pinned.value).toBe('Downloads the official release, checked first · Uses an API key you add');
    // A pinned plan's text describes Ferretry's own download and is never shown as the row's words.
    expect(pinned.value.toLowerCase()).not.toContain('npm');
    expect(pinned.plan).toEqual({ command: 'npm download x', pinned: true });
    expect(rowFacts(tool, host('not-installed', { kind: 'runnable', command: 'x' }), true).value).toBe('Installing…');
  });
  test("a tool with no install step shows the harness's own sentence and is not pickable; a sentence with a path says only Not installed", () => {
    const antigravity: Harness = {
      key: 'x',
      label: 'X',
      install: { found: false, reason: 'Needs a Google sign-in · install it yourself: antigravity.google/download' },
    };
    expect(rowFacts(antigravity, undefined, false)).toMatchObject({
      status: 'not-installed',
      value: 'Needs a Google sign-in · install it yourself: antigravity.google/download',
      disabled: true,
    });
    for (const reason of [
      'claude is set to run /opt/x/bin/claude, which is not there',
      'looked in ~/.local/bin',
      'C:\\tools\\x.exe is gone',
    ])
      expect(rowFacts({ key: 'x', label: 'X', install: { found: false, reason } }, undefined, false).value).toBe(
        'Not installed',
      );
  });
  test('install-on-Next targets only ticked + not installed + runnable tools', () => {
    const tools: readonly Harness[] = [
      { key: 'a', label: 'A', install: { found: false, reason: 'no' } },
      { key: 'b', label: 'B', install: { found: false, reason: 'no' } },
      { key: 'c', label: 'C', install: { found: true, version: '1' } },
      { key: 'd', label: 'D', install: { found: false, reason: 'no' } },
      { key: 'e', label: 'E' },
    ];
    const hosts = hostToolsOf({
      a: { stage: 'not-installed', install: { kind: 'runnable', command: 'install a' } },
      b: { stage: 'not-installed', install: { kind: 'no-package-manager', reason: 'none' } },
      c: { stage: 'ready', install: null },
      e: { stage: 'not-installed', install: { kind: 'runnable', command: 'install e' } },
    } as never);
    const everything: Pick = { ticked: ['a', 'b', 'c', 'd', 'e'], others: {}, decided: true };
    expect(installTargets(everything, tools, hosts).map(target => [target.harness.key, target.command])).toEqual([
      ['a', 'install a'],
    ]);
    expect(installTargets({ ticked: ['b', 'c', 'd'], others: {}, decided: true }, tools, hosts)).toEqual([]);
    expect(installTargets({ ticked: [], others: {}, decided: true }, tools, hosts)).toEqual([]);
  });
  test('the status line counts the pick and names the tools that sign in next', () => {
    const tools: readonly Harness[] = [
      { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '1' } },
      { key: 'codex', label: 'Codex', install: { found: true, version: '1' } },
    ];
    const hosts = hostToolsOf({
      'claude-code': { stage: 'ready', install: null },
      codex: { stage: 'needs-sign-in', install: null },
    } as never);
    expect(statusLine({ ticked: ['claude-code', 'codex'], others: {} }, [], tools, hosts, signsInHere)).toBe(
      '2 selected · Codex signs in next',
    );
    expect(statusLine({ ticked: ['claude-code'], others: {} }, [], tools, hosts, signsInHere)).toBe('1 selected');
    expect(statusLine({ ticked: [], others: {} }, [], tools, hosts, signsInHere)).toBe('Nothing selected');
  });
  test('it promises a sign-in only for a tool the next page has a row for', () => {
    const tools = ['codex', 'agy', 'copilot'].map(key => ({
      key,
      label: key,
      install: { found: true, version: '1' },
      ...(key === 'agy' ? { signIn: 'machine' } : {}),
    })) as unknown as readonly Harness[];
    const needs = { stage: 'needs-sign-in', install: null };
    const hosts = hostToolsOf({ codex: needs, agy: needs, copilot: needs } as never);
    expect(statusLine({ ticked: ['codex', 'agy', 'copilot'], others: {} }, [], tools, hosts, signsInHere)).toBe(
      '3 selected · codex and agy sign in next',
    );
    // A tool that is not here, with no plan to install it, does not sign in next.
    const gone = tools.map(tool => ({ ...tool, install: { found: false as const, reason: 'not here' } }));
    expect(statusLine({ ticked: ['codex', 'agy'], others: {} }, [], gone, hosts, signsInHere)).toBe('2 selected');
  });
});

describe('the harnesses the page lists come from the registry', () => {
  const third: Harness = { key: 'fake-third', label: 'Fake Third' };

  test('Claude Code leads whatever order the registry gave, and the rest keep theirs', () => {
    expect(listedHarnesses([HARNESSES[1]!, third, HARNESSES[0]!]).map(harness => harness.key)).toEqual([
      'claude-code',
      'codex',
      'fake-third',
    ]);
  });

  test('the seven stand in the one order whatever the registry gave, installed or not, and the rest follow', () => {
    const keys = [
      'dsh',
      'ferretry-strict',
      'copilot',
      'fake-third',
      'opencode',
      'kiro',
      'ferretry-free',
      'antigravity',
      'codex',
      'claude-code',
    ];
    expect(listedHarnesses(keys.map(key => ({ key, label: key }))).map(harness => harness.key)).toEqual([
      'claude-code',
      'codex',
      'antigravity',
      'kiro',
      'opencode',
      'ferretry-free',
      'ferretry-strict',
      'copilot',
      'dsh',
      'fake-third',
    ]);
  });

  test('only an installed tool is ticked at first', () => {
    expect(defaultPick([HARNESSES[1]!, third, HARNESSES[0]!]).ticked).toEqual(['claude-code']);
    expect(defaultPick([HARNESSES[1]!, third]).ticked).toEqual([]);
    expect(defaultPick([]).ticked).toEqual([]);
  });

  test('a third harness is listed, ticked, walked and left out like the first two, with no edit here', () => {
    const installed = [...HARNESSES, third];
    expect(segmentsOf(defaultPick(installed), [], installed)).toEqual({
      on: ['claude-code'],
      off: ['codex', 'fake-third'],
    });
    expect(segmentsOf(withTicked(defaultPick(installed), 'fake-third', true), [], installed).on).toEqual([
      'claude-code',
      'fake-third',
    ]);
    expect(withTicked(withTicked(DEFAULT_PICK, 'codex', true), 'codex', true).ticked).toEqual(['claude-code', 'codex']);
    expect(withTicked(DEFAULT_PICK, 'claude-code', false).ticked).toEqual([]);
  });

  test('a harness the registry does not list is never walked, however the memory ticked it', () => {
    expect(segmentsOf({ ticked: ['gone', 'codex'], others: {} }, [], HARNESSES)).toEqual({
      on: ['codex'],
      off: ['claude-code'],
    });
  });

  test('the flow reads the harness pages from the registry too: a third harness page keeps the picker asking', () => {
    const daemon: PairedDaemon = {
      id: 'fy_daemon_a',
      name: 'Studio',
      steps: [
        {
          plugin: 'onboarding',
          id: 'agents',
          title: 'agents',
          order: 2,
          side: 'daemon',
          stepHost: true,
          state: 'done',
          group: 'g',
        },
        {
          plugin: 'fake-third',
          id: 'sign-in',
          title: 'sign-in',
          order: 60,
          side: 'daemon',
          stepHost: true,
          state: 'pending',
          group: 'g',
        },
      ],
    };
    const pages = pagesOf(
      flattenFlow({ journey: 'first-time', target: daemon.id, daemons: [daemon], ledger: EMPTY_LEDGER }),
    );
    expect(answeredBefore(pages, new Set(), [third]).has('onboarding.agents')).toBe(false);
    expect(answeredBefore(pages, new Set(), HARNESSES).has('onboarding.agents')).toBe(true);
  });
});

describe("a provider's harness choice follows the listed order, whatever order the registry gave", () => {
  test('Claude Code before Codex even when the registry lists Codex first', () => {
    const reversed: readonly Harness[] = [HARNESSES[1]!, HARNESSES[0]!];
    expect(providersOf(catalog, reversed).map(provider => provider.harnesses)).toEqual([
      ['claude-code'],
      ['claude-code', 'codex'],
    ]);
  });
});

describe('the built-in Ferretry harness: one row for both keys', () => {
  const FERRETRY: readonly Harness[] = [
    { key: 'ferretry-free', label: 'Ferretry (free)', install: { found: true, version: '5.0.0' } },
    { key: 'ferretry-strict', label: 'Ferretry (strict)', install: { found: true, version: '5.0.0' } },
  ];
  const NONE_FOUND: readonly Harness[] = [
    { key: 'claude-code', label: 'Claude Code', install: { found: false, reason: 'Claude Code is not installed' } },
    { key: 'codex', label: 'Codex', install: { found: false, reason: 'Codex is not installed' } },
    ...FERRETRY,
  ];
  const ONE_FOUND: readonly Harness[] = [HARNESSES[0] as Harness, HARNESSES[1] as Harness, ...FERRETRY];

  test('no Claude Code or Codex found: both Ferretry keys are ticked, and nothing else', () => {
    expect(defaultPick(NONE_FOUND).ticked).toEqual(['ferretry-free', 'ferretry-strict']);
  });

  test('one of them found: Ferretry is not ticked', () => {
    expect(defaultPick(ONE_FOUND).ticked).toEqual(['claude-code']);
  });

  test('another tool still being checked: Ferretry is not ticked yet (no tick that flips a moment later)', () => {
    const checking: readonly Harness[] = [{ key: 'claude-code', label: 'Claude Code' }, ...FERRETRY];
    expect(defaultPick(checking).ticked).toEqual([]);
  });

  test('a machine that lists only Ferretry ticks it', () => {
    expect(defaultPick(FERRETRY).ticked).toEqual(['ferretry-free', 'ferretry-strict']);
  });

  test('each row says how it differs, and "Nothing to install", and carries no plan', () => {
    const [free, strict] = FERRETRY as readonly [Harness, Harness];
    for (const harness of FERRETRY) {
      const facts = rowFacts(harness, undefined, false);
      expect(facts.statusLabel).toBe('Built in');
      expect(facts.disabled).toBe(false);
      expect(facts.plan).toBeUndefined();
    }
    expect(rowFacts(free, undefined, false).value).toBe(
      'Short instructions and one tool, the terminal. Nothing to install.',
    );
    expect(rowFacts(strict, undefined, false).value).toBe(
      'Full instructions and a fixed set of tools. Nothing to install.',
    );
    // Before the install fact has arrived, they are still tickable and need nothing.
    const unknown = rowFacts({ key: 'ferretry-free', label: 'Ferretry Free' }, undefined, false);
    expect(unknown.disabled).toBe(false);
    expect(unknown.value).toContain('Nothing to install');
  });

  test('ticking Ferretry installs nothing, even when a scan wrongly offered a plan', () => {
    const hosts = hostToolsOf({
      'ferretry-free': { stage: 'not-installed', install: { kind: 'runnable', command: 'install ferretry' } },
    } as never);
    expect(installTargets(defaultPick(NONE_FOUND), NONE_FOUND, hosts)).toEqual([]);
  });

  test('Free and Strict are two rows, each ticked on its own, and the run walks the ones ticked', () => {
    expect(defaultPick(NONE_FOUND).ticked).toEqual(['ferretry-free', 'ferretry-strict']);
    const off = withTickedKeys(defaultPick(NONE_FOUND), []);
    expect(off.ticked).toEqual([]);
    expect(off.decided).toBe(true);
    const strictOnly = withTickedKeys(off, ['ferretry-strict']);
    expect(segmentsOf(strictOnly, [], NONE_FOUND).on).toEqual(['ferretry-strict']);
    const on = withTickedKeys(off, ['claude-code', 'ferretry-free']);
    expect(segmentsOf(on, [], NONE_FOUND).on).toEqual(['claude-code', 'ferretry-free']);
    expect(statusLine(on, [], NONE_FOUND, {}, () => false)).toBe('2 selected');
  });

  describe('while the harness has not been built (the stub answers found: false)', () => {
    const STUB: readonly Harness[] = [
      {
        key: 'ferretry-free',
        label: 'Ferretry (free)',
        install: { found: false, reason: 'The Ferretry harness is not built yet.' },
      },
      {
        key: 'ferretry-strict',
        label: 'Ferretry (strict)',
        install: { found: false, reason: 'The Ferretry harness is not built yet.' },
      },
    ];
    const FRESH: readonly Harness[] = [
      { key: 'claude-code', label: 'Claude Code', install: { found: false, reason: 'Claude Code is not installed' } },
      { key: 'codex', label: 'Codex', install: { found: false, reason: 'Codex is not installed' } },
      ...STUB,
    ];

    test('each row is listed, cannot be ticked, and says why', () => {
      for (const key of ['ferretry-free', 'ferretry-strict']) {
        const harness = FRESH.find(each => each.key === key) as Harness;
        const facts = rowFacts(harness, undefined, false);
        expect(facts.disabled).toBe(true);
        expect(facts.value).toBe('The Ferretry harness is not built yet.');
      }
      expect(defaultPick(FRESH).ticked).toEqual([]);
    });

    test('it is never ticked: a fresh machine ticks nothing, so Next stays held as before', () => {
      expect(defaultPick(FRESH).ticked).toEqual([]);
      expect(defaultPick(STUB).ticked).toEqual([]);
    });

    test('a harness that has not answered yet is listed and not ticked while another tool is being checked', () => {
      const unknown: readonly Harness[] = [{ key: 'ferretry-free', label: 'Ferretry (free)' }, ...FRESH.slice(0, 2)];
      expect(defaultPick(unknown).ticked).toEqual([]);
    });

    test('only the key that reports found is ticked', () => {
      const half: readonly Harness[] = [FERRETRY[0] as Harness, STUB[1] as Harness];
      expect(defaultPick(half).ticked).toEqual(['ferretry-free']);
    });
  });
});
