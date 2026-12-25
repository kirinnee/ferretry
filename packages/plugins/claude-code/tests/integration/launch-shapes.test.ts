/**
 * EVERY LAUNCH SHAPE PRODUCES WHAT IT DID (FT-24 part b): the argv, the environment handed to the runner, the files of the
 * home and the launch record of 96 different Claude launches, over the real kernel roots, against what they were before the
 * launch builder was gathered into one place for two callers. A shape that differs says which of the three parts did.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchPart, LaunchSpec, Runner } from '@ferretry/core-ferrets/contract';
import { ok } from '@ferretry/std';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { CLAUDE_CODE_CONFIG, CLAUDE_CODE_HOOKS, CLAUDE_CODE_SETTINGS } from '../../contract/index.ts';
import { ClaudeHarness } from '../../daemon/adapters/claude-harness.ts';
import { PaneDirectory } from '../../daemon/adapters/tmux-pane.ts';
import { CLAUDE_TOKEN_HANDOFF_ENV } from '../../daemon/lib/harness/launch.ts';
import golden from './support/launch-shapes.json' with { type: 'json' };

const SHAPES = 96;
let fixture = '';

beforeAll(async () => {
  fixture = await mkdtemp(join(tmpdir(), 'claude-launch-shapes-'));
});
afterAll(async () => {
  await rm(fixture, { recursive: true, force: true });
});

/** A fixed, portable stream of choices: the same shapes on every machine and every run. */
function chooser(seed: number) {
  let state = (seed + 1) * 2_654_435_761;
  return <T>(...options: readonly T[]): T => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return options[Math.floor(state / 65_536) % options.length] as T;
  };
}

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : typeof value === 'object' && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, inner]) => [key, sorted(inner)]),
        )
      : value;

async function launch(
  seed: number,
  forcedMode?: 'auto' | 'interactive',
): Promise<{ run: string; home: string; record: string }> {
  const pick = chooser(seed);
  const root = join(fixture, `s${seed}${forcedMode ?? ''}`);
  const home = join(root, 'fy-home/state/claude-code/agent-homes/f1');
  await mkdir(home, { recursive: true });
  for (const folder of [
    'fy-home',
    'fy-home/state',
    'fy-home/state/claude-code',
    'fy-home/state/claude-code/agent-homes',
  ])
    await chmod(join(root, folder), 0o700);
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: join(root, 'fy-home'), plugin: 'claude-code', worktrees: join(root, 'worktrees') },
    ['agent-homes', 'harness-history'],
    () => undefined,
  );
  const config = {
    searchPaths: [],
    permissionMode: pick('auto', 'skip'),
    dangerousRmWaiver: pick(false, true),
    ...pick<{ channels?: boolean }>({}, { channels: true }, { channels: false }),
  };
  const items = pick(false, true);
  const collections = new Map<unknown, ReadonlyMap<string, unknown>>([
    [
      CLAUDE_CODE_SETTINGS,
      new Map(
        items
          ? [
              ['b', { settings: { theme: 'dark', permissions: { allow: ['Read'] } }, flags: ['--add-dir', '/extra'] }],
              ['a', { settings: { theme: 'light', env: { A: '1' } }, flags: ['--verbose'] }],
            ]
          : [],
      ),
    ],
    [
      CLAUDE_CODE_HOOKS,
      new Map(items ? [['h', { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] } }]] : []),
    ],
  ]);
  let record: unknown;
  let run: unknown;
  const harness = new ClaudeHarness({
    selected: async () => ({ settings: { has: () => true }, hooks: { has: () => true } }) as never,
    roots,
    config: {
      fileState: () => ({ state: 'valid', inEffect: true, sentences: [] }),
      file: (definition: unknown) => (definition === CLAUDE_CODE_CONFIG ? config : undefined),
      collection: (definition: unknown) => collections.get(definition) ?? new Map(),
    } as never,
    state: {
      write: async (_def: unknown, value: unknown) => {
        record = value;
      },
      read: async () => ({ ok: true, value: undefined }),
      remove: async () => {},
      version: async () => undefined,
    } as never,
    spawn: { run: async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }) } as never,
    clock: { sleep: async () => {}, after: () => () => {}, nowMs: () => 1 } as never,
    redaction: {} as never,
    location: { locate: async () => ({ outcome: 'located', path: '/opt/bin/claude' }) } as never,
    probe: { version: async () => ({ state: 'ok', version: pick('2.1.220', '2.1.327') }) } as never,
    update: {} as never,
    panes: new PaneDirectory(),
    permission: {} as never,
    dialog: {} as never,
    newConversationId: () => 'conv-new',
    historyHome: async () => join(root, 'history'),
    hasProc: async () => true,
    ...pick<{ fyCommand?: string }>({}, { fyCommand: '/opt/bin/fy' }),
  });
  const parts: LaunchPart[] = [];
  if (pick(false, true)) parts.push({ kind: 'instruction', id: 'p', text: ' From a plugin. ' } as LaunchPart);
  if (pick(false, true))
    parts.push({ kind: 'mcp', plugin: 'x', name: 'docs', config: { command: 'docs-mcp' } } as unknown as LaunchPart);
  if (pick(false, true)) parts.push({ kind: 'compact', at: pick(120_000, 180_000) });
  if (pick(false, true)) parts.push({ kind: 'account', organizationType: pick('claude_max', 'claude_team') });
  if (pick(false, false, true))
    parts.push({
      kind: 'project-settings',
      plugin: 'mcp',
      documents: [{ model: 'repo', env: { B: '2' } }],
      directories: ['/work', 'relative'],
      content: false,
    } as unknown as LaunchPart);
  const spec = {
    ferret: 'f1',
    name: 'a',
    role: 'lead',
    harness: 'claude-code',
    folder: '/work',
    home,
    // The stream still takes its choice, so every other choice of the shape is the same whichever mode is forced.
    mode: ((chosen: 'auto' | 'interactive') => forcedMode ?? chosen)(pick('auto', 'interactive')),
    instructions: pick([], [{ plugin: 'x', id: 'i', text: 'Be brief.', when: {} }]),
    parts,
    ...pick<{ model?: string }>({}, { model: 'opus' }, { model: 'claude-opus-4-8[1m]' }),
    ...pick<{ effort?: string }>({}, { effort: 'high' }),
    ...pick<{ options?: { fast?: boolean } }>({}, { options: { fast: true } }, { options: { fast: false } }),
    ...pick<{ readable?: string[] }>({}, { readable: ['/data/turns', 'relative'] }),
  } as unknown as LaunchSpec;
  const env = { names: pick([], [CLAUDE_TOKEN_HANDOFF_ENV], ['SOME_KEY']) } as never;
  const runner = {
    key: 'tmux',
    start: async (spec: unknown) => {
      run = spec;
      return ok({ handle: '%1', startedAt: '2026-11-01T10:00:00.000Z' });
    },
    stop: async () => {},
  } as unknown as Runner;
  const started = pick(false, true)
    ? await harness.resume(spec, runner, env, 'conv-old')
    : await harness.start(spec, runner, env);
  if (!started.ok) throw new Error(`shape ${seed} did not start`);
  const files: Record<string, string> = {};
  for (const name of (await readdir(home, { withFileTypes: true })).filter(entry => entry.isFile()))
    files[name.name] = await readFile(join(home, name.name), 'utf8');
  const digest = (value: unknown): string =>
    createHash('sha256')
      .update(JSON.stringify(sorted(value)).replaceAll(root, '<root>'))
      .digest('hex')
      .slice(0, 16);
  return { run: digest(run), home: digest(files), record: digest(record) };
}

describe('a Claude launch', () => {
  test(`produces the same argv, environment, home files and record over ${SHAPES} shapes`, async () => {
    const seen: { run: string; home: string; record: string }[] = [];
    for (let seed = 0; seed < SHAPES; seed += 1) seen.push(await launch(seed));
    // The shapes are not all one launch: a chooser that stopped choosing would pass against a golden of its own.
    expect(new Set(seen.map(one => one.run)).size).toBeGreaterThan(60);
    expect(new Set(seen.map(one => one.home)).size).toBeGreaterThan(60);
    expect(seen).toEqual(golden);
  });
});

describe('a Claude launch and the ferret’s mode', () => {
  test(`takes the same argv, environment, home files and record whether the ferret is auto or interactive, over ${SHAPES} shapes`, async () => {
    // owner, Dec 25: a ferret a person starts is Interactive, a program's is Auto. The launch must not read which: the
    // permission mode and the fixed layer come from the machine's setting, so nothing a person starts runs with other permissions.
    for (let seed = 0; seed < SHAPES; seed += 1) {
      const auto = await launch(seed, 'auto');
      const interactive = await launch(seed, 'interactive');
      expect(interactive, `shape ${seed}`).toEqual(auto);
    }
  });
});
