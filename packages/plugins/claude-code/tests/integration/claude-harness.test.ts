import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  HarnessTranscriptReplaced,
  type LaunchSpec,
  type Runner,
  type RunnerReplyPane,
  type TranscriptEntry,
} from '@ferretry/core-ferrets/contract';
import { FakeRunner, harnessConformance } from '@ferretry/core-ferrets/contract/testing';
import type { FerretId, Log, SpawnResult, StatePort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { createConfigFiles } from '../../../../core/kernel/host/config/service.ts';
import { createMemoryHostFs } from '../../../../core/kernel/host/state/memory-fs.ts';
import { state as kernelState } from '@ferretry/kernel/host';
import {
  CLAUDE_CODE_CONFIG,
  CLAUDE_CODE_HOOKS,
  CLAUDE_CODE_LAUNCH_SETTINGS,
  CLAUDE_CODE_SETTINGS,
  HarnessConfigSchema,
} from '../../contract/index.ts';
import { type Instant, ok } from '@ferretry/std';
import { defineState } from '@ferretry/kernel/contract';
import { CHANNEL_LAUNCH_ENV } from '@ferretry/plugin-runtimes/contract';
import { ClaudeHarness } from '../../daemon/adapters/claude-harness.ts';
import { homeConversationRecord } from '../../daemon/lib/harness/run.ts';
import {
  CLAUDE_TOKEN_HANDOFF_ENV,
  HOME_FILES,
  TOKEN_FD_SCRIPT,
  TOKEN_LAUNCH_SETTINGS_ENV,
  TOKEN_LAUNCH_SETTINGS_KEYS,
} from '../../daemon/lib/harness/launch.ts';
import { API_KEY_SEED_NAME, API_KEY_SEED_SCRIPT, API_KEY_SEED_SHELL } from '../../daemon/lib/harness/api-key-seed.ts';
import { CLAUDE_RUNTIME_SWITCH } from '../../daemon/lib/harness/runtime-switch.ts';
import { PaneDirectory } from '../../daemon/adapters/tmux-pane.ts';
import { ClaudeProjectApprovals } from '../../daemon/lib/project-approvals.ts';
import { HarnessUpdateRefusal } from '../../daemon/lib/update/service.ts';
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  truncate,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MASKED, SECRET, standIn } from '../support/masking-stand-in.ts';
import { ensureInternalRootBases, rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';

const FERRET = 'f1' as FerretId;
let fixture: string;
let HOME: string;
let HISTORY: string;
beforeEach(async () => {
  fixture = await mkdtemp(join(tmpdir(), 'claude-harness-unit-'));
  HOME = join(fixture, 'fy-home/state/claude-code/agent-homes/f1');
  HISTORY = join(fixture, 'owner/.claude');
  await mkdir(HOME, { recursive: true });
  await mkdir(join(fixture, 'fy-home/state/claude-code/agent-homes/f2'), { recursive: true });
  await mkdir(HISTORY, { recursive: true });
  // A real FY_HOME is private (the daemon makes it 0700); a temp folder made under a group-writable umask is not, and the
  // launch refuses to put a credential under a chain another user could rewrite.
  for (const folder of [
    'fy-home',
    'fy-home/state',
    'fy-home/state/claude-code',
    'fy-home/state/claude-code/agent-homes',
  ])
    await chmod(join(fixture, folder), 0o700);
});
/** Every byte handle a test opened: the single consumer closes them, and so does the test (a descriptor is never left to the GC). */
const heldHandles: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const held of heldHandles.splice(0)) await held.close();
  await rm(fixture, { recursive: true, force: true });
});
const T = '2026-11-01T10:00:00.000Z' as Instant;
const quietLog: Log = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child: () => quietLog,
};

let elapsed = 0;

function build(
  options: {
    located?: boolean;
    tmux?: (args: readonly string[]) => number;
    state?: StatePort;
    config?: { file: () => unknown; collection: (definition: unknown) => unknown; fileState?: () => unknown };
    /** What `tmux capture-pane` prints: the frame of the ferret's pane. */
    frame?: string;
    /** A machine with no tmux to start: every call fails to launch. */
    spawnThrows?: boolean;
    location?: unknown;
    update?: unknown;
    permission?: unknown;
    dialog?: unknown;
    /** The settings and hooks the launching runtime's profile selects; default: every configured item. */
    selected?: (runtime: string | undefined) => Promise<{ settings: ReadonlySet<string>; hooks: ReadonlySet<string> }>;
    /** Roots in place of the real ones (a stub that refuses or throws, for the doubt branches). */
    roots?: ReturnType<typeof rootsPortFor>;
    /** The clock's milliseconds; default: every ask is a long time after the last (no memory of a conversation's file). */
    nowMs?: () => number;
    /** Whether the host has `/proc` (a token launch is refused when it is not known to). */
    hasProc?: () => Promise<boolean>;
    /** The redaction in place of the stand-in that masks the word SECRET. */
    redaction?: unknown;
    /** The ferret's pane as a pane draft reads it (the harness seam's `replyPane`); absent: the harness offers no draft. */
    replyPane?: (ferret: FerretId) => Promise<RunnerReplyPane | undefined>;
  } = {},
) {
  /** The roots the harness is built on; default: the kernel's own over the fixture home. */
  const realRoots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    {
      home: join(fixture, 'fy-home'),
      plugin: 'claude-code',
      worktrees: join(fixture, 'worktrees'),
    },
    ['agent-homes', 'harness-history'],
    () => undefined,
  );
  const roots = options.roots ?? realRoots;
  const writeHome = async (relative: string, text: string) => {
    const home = roots.root('agent-homes', { subfolder: FERRET });
    const path = home.resolve(relative);
    if (!path.ok) throw new Error('invalid test fixture path');
    await home.writeText(path.value, text);
  };
  const tmux: string[][] = [];
  const panes = new PaneDirectory();
  const harness = new ClaudeHarness({
    selected: options.selected ?? (async () => ({ settings: EVERYTHING, hooks: EVERYTHING })),
    roots,
    config: {
      fileState: () => ({ state: 'valid', inEffect: true, sentences: [] }),
      ...(options.config ?? {
        file: () => ({ searchPaths: [], permissionMode: 'auto' }),
        collection: () => new Map(),
      }),
    } as never,
    state: options.state ?? new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]),
    spawn: {
      run: async (_program: string, args: readonly string[]): Promise<SpawnResult> => {
        tmux.push([...args]);
        if (options.spawnThrows === true) throw new Error('tmux is not installed');
        return {
          exitCode: options.tmux?.(args) ?? 0,
          signal: null,
          stdout: args[0] === 'capture-pane' ? (options.frame ?? '') : '',
          stderr: '',
        } as SpawnResult;
      },
    } as never,
    clock: {
      sleep: async () => {},
      after: () => () => {},
      nowMs: options.nowMs ?? (() => (elapsed += 60_000)),
    } as never,
    redaction: (options.redaction ?? {
      read: async (fn: (scope: unknown) => unknown) =>
        await fn({
          text: (s: string) => s.replaceAll('SECRET', '******'),
          lines: (l: unknown) => l,
          cells: (g: unknown) => g,
        }),
    }) as never,
    location: (options.location ?? {
      locate: async () =>
        options.located === false
          ? { outcome: 'absent', searched: ['PATH'] }
          : { outcome: 'located', path: '/opt/bin/claude', rule: 'x', declaredBy: 'PATH' },
    }) as never,
    probe: { version: async () => ({ state: 'ok', version: '2.1.220' }) } as never,
    update: (options.update ?? {}) as never,
    panes,
    permission: (options.permission ?? {}) as never,
    dialog: (options.dialog ?? {}) as never,
    newConversationId: () => 'conv-1',
    historyHome: async () => HISTORY,
    ...(options.hasProc === undefined ? {} : { hasProc: options.hasProc }),
    ...(options.replyPane === undefined ? {} : { replyPane: options.replyPane }),
  });
  const openBytes = harness.transcriptBytes.bind(harness);
  harness.transcriptBytes = async ferret => {
    const handle = await openBytes(ferret);
    if (handle !== undefined) heldHandles.push(handle);
    return handle;
  };
  return { harness, roots, writeHome, tmux, panes };
}

/** Names every component: for the tests that are not about which components a runtime selects. */
const EVERYTHING = { has: () => true } as unknown as ReadonlySet<string>;

const spec = (more: Record<string, unknown> = {}): LaunchSpec =>
  ({
    ferret: FERRET,
    name: 'a',
    role: 'lead',
    harness: 'claude-code',
    folder: '/work',
    home: HOME,
    instructions: [{ plugin: 'x', id: 'i', text: 'Be brief.', when: {} }],
    parts: [{ kind: 'mcp', name: 'docs', config: { command: 'docs-mcp' } }],
    ...more,
  }) as unknown as LaunchSpec;

const runner = (started: { command?: readonly string[]; cwd?: string; execChain?: readonly string[] }): Runner =>
  ({
    key: 'tmux',
    start: async (run: { command: readonly string[]; cwd: string; execChain?: readonly string[] }) => {
      started.command = run.command;
      started.execChain = run.execChain;
      started.cwd = run.cwd;
      return ok({ handle: '%7', startedAt: T });
    },
    stop: async () => {},
  }) as unknown as Runner;

describe('ClaudeHarness', () => {
  test('S40 prepares isolated per-ferret homes using the real kernel roots and validates spec.home', async () => {
    const { harness } = build();
    await harness.prepareHome(spec());
    const secondHome = join(fixture, 'fy-home/state/claude-code/agent-homes/f2');
    await harness.prepareHome(spec({ ferret: 'f2', home: secondHome, instructions: [], parts: [] }));
    expect(await readFile(join(HOME, 'CLAUDE.md'), 'utf8')).toBe('Be brief.\n');
    expect(await readFile(join(secondHome, 'CLAUDE.md'), 'utf8')).toBe('');
    await expect(harness.prepareHome(spec({ home: secondHome }))).rejects.toThrow('does not match');
    await expect(harness.prepareHome(spec({ ferret: '../f2' }))).rejects.toThrow('plain name');
  });

  test('S41 real roots refuse a home settings symlink that escapes its ferret subfolder', async () => {
    const { harness } = build();
    await Bun.write(join(fixture, 'outside.json'), '{}');
    await symlink(join(fixture, 'outside.json'), join(HOME, 'settings.json'));
    await expect(harness.prepareHome(spec())).rejects.toThrow('link_escape');
  });

  const AGENT_HOMES = () => join(fixture, 'fy-home/state/claude-code/agent-homes');
  const listing = async (folder: string) => (await readdir(folder)).sort();

  for (const target of ['sibling', 'outside'] as const) {
    test(`S42 a ferret home linked to a ${target} folder is refused before any write`, async () => {
      const { harness } = build();
      const destination = target === 'sibling' ? join(AGENT_HOMES(), 'f2') : join(fixture, 'outside');
      await mkdir(destination, { recursive: true });
      await writeFile(join(destination, 'CLAUDE.md'), 'other-home-fixture');
      const linked = join(AGENT_HOMES(), 'f3');
      await symlink(destination, linked);
      const f3 = spec({ ferret: 'f3', home: linked });
      await expect(harness.prepareHome(f3)).rejects.toThrow('root refused');
      await expect(harness.start(f3, runner({}), { names: [] } as never)).rejects.toThrow('root refused');
      expect(await listing(destination)).toEqual(['CLAUDE.md']);
      expect(await readFile(join(destination, 'CLAUDE.md'), 'utf8')).toBe('other-home-fixture');
      expect((await lstat(linked)).isSymbolicLink()).toBe(true);
    });
  }

  test('S42 a linked agent-homes parent is refused before any write', async () => {
    const { harness } = build();
    const outside = join(fixture, 'outside');
    await mkdir(outside);
    await rm(AGENT_HOMES(), { recursive: true });
    await symlink(outside, AGENT_HOMES());
    await expect(harness.prepareHome(spec({ ferret: 'f9', home: join(AGENT_HOMES(), 'f9') }))).rejects.toThrow(
      'link_escape',
    );
    expect(await readdir(outside)).toEqual([]);
  });

  test('S42 a home swapped for a sibling link after launch is refused at read time', async () => {
    const { harness, writeHome } = build();
    const record = JSON.stringify({ type: 'assistant', uuid: 'theirs', timestamp: T, message: { content: [] } });
    await harness.start(spec(), runner({}), { names: [] } as never);
    // f2 holds a conversation association and transcript of its own, under f1's assigned id.
    const f2 = join(AGENT_HOMES(), 'f2');
    await writeFile(join(f2, 'conversation.json'), JSON.stringify({ format: 1, id: 'conv-1', cwd: '/work' }));
    await mkdir(join(f2, 'projects/-work'), { recursive: true });
    await writeFile(join(f2, 'projects/-work/conv-1.jsonl'), record);
    await writeHome('projects/-work/conv-1.jsonl', record.replace('theirs', 'ours'));
    expect((await harness.transcript.read(FERRET)).map(entry => entry.id)).toEqual(['ours']);
    await rm(HOME, { recursive: true });
    await symlink(f2, HOME);
    expect(await harness.transcript.read(FERRET)).toEqual([]);
    expect(await harness.usage.turns(FERRET)).toEqual([]);
    await expect(harness.prepareHome(spec())).rejects.toThrow('root refused');
    expect(await listing(f2)).toEqual(['conversation.json', 'projects']);
  });

  describe.each(['start', 'resume'] as const)(
    'a login’s environment is never written into the private --settings file (project .claude env wins) on %s',
    method => {
      const ENV = { ANTHROPIC_BASE_URL: 'https://fixture.invalid', ANTHROPIC_AUTH_TOKEN: 'FIXTURE-CREDENTIAL' };

      test('the file the argv names carries no env, whatever env the launch hands the child, and no argv holds a value', async () => {
        const { harness } = build();
        const started: { command?: readonly string[] } = {};
        const input = spec({
          parts: [
            { kind: 'env', env: ENV },
            { kind: 'shell', name: 'sh', env: { ANTHROPIC_AUTH_TOKEN: 'FIXTURE-CREDENTIAL' } },
            { kind: 'compact', at: 200_000 },
          ],
        });

        const result =
          method === 'start'
            ? await harness.start(input, runner(started), { names: [] } as never)
            : await harness.resume(input, runner(started), { names: [] } as never, 'conv-resume');

        expect(result.ok).toBe(true);
        const file = join(HOME, 'launch-settings.json');
        const written = JSON.parse(await readFile(file, 'utf8')) as { env?: unknown; autoCompactWindow?: number };
        expect(written.env).toBeUndefined();
        expect(written.autoCompactWindow).toBe(200_000);
        expect(await readFile(file, 'utf8')).not.toContain('FIXTURE-CREDENTIAL');
        expect((await lstat(file)).mode & 0o777).toBe(0o600);
        expect(started.command).toContain(file);
        expect(JSON.stringify(started.command)).not.toContain('FIXTURE-CREDENTIAL');
      });

      test('a pin part or a login env from an older caller is ignored: the file still carries no env', async () => {
        const { harness } = build();
        const started: { command?: readonly string[] } = {};
        const stale = {
          ...spec({ parts: [{ kind: 'pin', env: ENV } as never] }),
          loginEnv: ENV,
        } as never;

        const result =
          method === 'start'
            ? await harness.start(stale, runner(started), { names: [] } as never)
            : await harness.resume(stale, runner(started), { names: [] } as never, 'conv-resume');

        expect(result.ok).toBe(true);
        const file = join(HOME, 'launch-settings.json');
        expect(JSON.parse(await readFile(file, 'utf8')).env).toBeUndefined();
        expect(await readFile(file, 'utf8')).not.toContain('FIXTURE-CREDENTIAL');
      });

      test('is absent when the launch carries no env either', async () => {
        const { harness } = build();
        const started: { command?: readonly string[] } = {};

        await harness.start(spec({ parts: [] }), runner(started), { names: [] } as never);

        expect(JSON.parse(await readFile(join(HOME, 'launch-settings.json'), 'utf8')).env).toBeUndefined();
      });
    },
  );

  describe('the checked directory chain (v4 parity): no credential under a folder another user could rewrite', () => {
    const ANCESTORS = [
      ['FY_HOME', 'fy-home'],
      ['state', 'fy-home/state'],
      ['the plugin’s state folder', 'fy-home/state/claude-code'],
      ['agent-homes', 'fy-home/state/claude-code/agent-homes'],
    ] as const;

    for (const [label, relative] of ANCESTORS) {
      test(`a ${label} writable by everyone (0777) refuses the launch, writes nothing and calls no runner`, async () => {
        const { harness } = build();
        const ancestor = join(fixture, relative);
        await chmod(ancestor, 0o777);
        const started: { command?: readonly string[] } = {};

        await expect(
          harness.start(spec({ parts: [{ kind: 'env', env: { A: 'fixture' } }] }), runner(started), {
            names: [],
          } as never),
        ).rejects.toThrow(/writable by its group or by everyone/u);

        expect(started.command).toBeUndefined();
        expect(await listing(HOME)).toEqual([]);
        // Nothing is narrowed behind the person's back: the check refuses, it does not repair.
        expect((await lstat(ancestor)).mode & 0o777).toBe(0o777);
      });
    }

    test('the same refusal comes from prepareHome, before any file of the home is written', async () => {
      const { harness } = build();
      await chmod(join(fixture, 'fy-home/state'), 0o770);

      await expect(harness.prepareHome(spec())).rejects.toThrow(/state is writable by its group or by everyone/u);

      expect(await listing(HOME)).toEqual([]);
    });

    test('a chain made writable AFTER the files were written is caught again immediately before the runner', async () => {
      const inner = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]);
      // The launch records its settings between the home's write and the runner call: the window being closed.
      const state = Object.assign(Object.create(inner), {
        write: async (...args: Parameters<typeof inner.write>) => {
          await chmod(join(fixture, 'fy-home/state/claude-code/agent-homes'), 0o777);
          return await inner.write(...args);
        },
      }) as typeof inner;
      const { harness } = build({ state });
      const started: { command?: readonly string[] } = {};

      await expect(harness.start(spec(), runner(started), { names: [] } as never)).rejects.toThrow(
        /agent-homes is writable by its group or by everyone/u,
      );

      expect(started.command).toBeUndefined();
    });

    test('a healthy private chain launches', async () => {
      const { harness } = build();
      const started: { command?: readonly string[] } = {};

      const result = await harness.start(spec(), runner(started), { names: [] } as never);

      expect(result.ok).toBe(true);
      expect(started.command).toBeDefined();
    });
  });

  test('a start names the programs the pane execs through, ending in Claude itself, for the runner to bind a first turn to', async () => {
    const { harness } = build();
    const started: { command?: readonly string[]; execChain?: readonly string[] } = {};

    const result = await harness.start(spec(), runner(started), { names: [] } as never);

    expect(result.ok).toBe(true);
    // `env`, the seed shell (`/bin/sh -c`), then the located claude binary: the argv's own order, by the names the kernel reports.
    expect(started.execChain?.slice(0, 2)).toEqual(['env', 'sh']);
    expect(started.execChain).toHaveLength(3);
    expect(started.command?.[0]).toBe('env');
    expect(started.command?.some(word => word.endsWith(`/${started.execChain?.[2]}`))).toBe(true);
  });

  test('S42 a fresh ferret with only the agent-homes parent gets a private home made by the kernel and launches', async () => {
    const { harness } = build();
    const fresh = join(AGENT_HOMES(), 'fresh');
    const started: { command?: readonly string[] } = {};
    const result = await harness.start(spec({ ferret: 'fresh', home: fresh }), runner(started), { names: [] } as never);
    expect(result.ok).toBe(true);
    expect((await lstat(fresh)).isDirectory()).toBe(true);
    expect((await lstat(fresh)).mode & 0o777).toBe(0o700);
    expect(await listing(fresh)).toEqual(
      [
        '.claude.json',
        'CLAUDE.md',
        'conversation.json',
        'keybindings.json',
        'launch-settings.json',
        'mcp.json',
        'settings.json',
        'skills',
      ].sort(),
    );
    expect(started.command).toContain(`CLAUDE_CONFIG_DIR=${fresh}`);
  });

  test('S42 first launch on a fresh FY_HOME: the kernel made the agent-homes base 0700 at boot, the launch makes the ferret home under it', async () => {
    // A brand-new home: no state folder at all, none of the fixture's planted homes.
    const fy = join(fixture, 'fy-home');
    await rm(fy, { recursive: true });
    await mkdir(fy, { mode: 0o700 });
    expect(
      await ensureInternalRootBases(
        nodeFs(() => 'fixture'),
        { home: fy, plugin: 'claude-code' },
        ['agent-homes', 'harness-history'],
      ),
    ).toEqual([]);
    expect((await lstat(AGENT_HOMES())).mode & 0o777).toBe(0o700);
    expect(await readdir(AGENT_HOMES())).toEqual([]);
    const { harness } = build();
    const started: { command?: readonly string[] } = {};
    expect((await harness.start(spec(), runner(started), { names: [] } as never)).ok).toBe(true);
    expect((await lstat(HOME)).mode & 0o777).toBe(0o700);
    expect(await readdir(AGENT_HOMES())).toEqual(['f1']);
    expect(started.command).toContain(`CLAUDE_CONFIG_DIR=${HOME}`);
  });

  test('S42 first launch on a fresh FY_HOME whose kernel did not run: the harness refuses and makes no base of its own', async () => {
    const fy = join(fixture, 'fy-home');
    await rm(fy, { recursive: true });
    await mkdir(fy, { mode: 0o700 });
    const { harness } = build();
    const started: { command?: readonly string[] } = {};
    await expect(harness.start(spec(), runner(started), { names: [] } as never)).rejects.toThrow('root refused');
    expect(started.command).toBeUndefined();
    expect(await readdir(fy)).toEqual([]);
  });

  test('S42 homeFor names state/claude-code/agent-homes/<ferret> through its own root, and that home launches', async () => {
    const { harness } = build();
    const fy = join(fixture, 'fy-home');
    expect(await harness.homeFor('f1' as FerretId)).toBe(HOME as never);
    expect(await harness.homeFor('fresh' as FerretId)).toBe(join(AGENT_HOMES(), 'fresh') as never);
    expect(await harness.homeFor('f2' as FerretId)).not.toBe(await harness.homeFor('f1' as FerretId));
    await expect(harness.homeFor('../f2' as FerretId)).rejects.toThrow('plain name');
    // The home Ferrets used to hand every harness (its own shared agent-homes) is refused before any write.
    const shared = join(fy, 'state/ferrets/agent-homes');
    await expect(harness.prepareHome(spec({ ferret: 'fresh', home: shared }))).rejects.toThrow('does not match');
    // A fresh ferret beside f1 and f2 on the existing agent-homes base launches in exactly homeFor's answer.
    const home = await harness.homeFor('fresh' as FerretId);
    await harness.prepareHome(spec({ ferret: 'fresh', home }));
    const started: { command?: readonly string[] } = {};
    expect((await harness.start(spec({ ferret: 'fresh', home }), runner(started), { names: [] } as never)).ok).toBe(
      true,
    );
    expect((await lstat(home)).mode & 0o777).toBe(0o700);
    expect(started.command).toContain(`CLAUDE_CONFIG_DIR=${home}`);
  });

  test('S42 an existing home is narrowed to 0700, and a home that is a file is refused', async () => {
    const { harness } = build();
    await chmod(HOME, 0o755);
    await harness.prepareHome(spec());
    expect((await lstat(HOME)).mode & 0o777).toBe(0o700);
    const asFile = join(AGENT_HOMES(), 'f4');
    await writeFile(asFile, 'not-a-folder');
    await expect(harness.prepareHome(spec({ ferret: 'f4', home: asFile }))).rejects.toThrow('root refused');
    expect(await readFile(asFile, 'utf8')).toBe('not-a-folder');
  });

  test('discovers conversations from an absolute read-only history scope with real roots', async () => {
    const { harness, roots } = build();
    await mkdir(join(HISTORY, 'projects/p'), { recursive: true });
    await Bun.write(join(HISTORY, 'projects/p/c-1.jsonl'), `${JSON.stringify({ cwd: '/work' })}\n`);
    await Bun.write(join(HISTORY, 'projects/p/c-2.jsonl'), `${JSON.stringify({ cwd: '/elsewhere' })}\n`);
    expect((await harness.conversations.list(spec().folder)).map(item => [item.id, item.folder])).toEqual([
      ['c-1', '/work'],
    ]);
    const history = roots.root('harness-history', { subfolder: HISTORY });
    const file = history.resolve('projects/p/c-1.jsonl');
    if (!file.ok) throw new Error('invalid fixture');
    await expect(history.writeText(file.value, 'changed')).rejects.toThrow('read_only');
    expect(roots.root('harness-history').resolve('projects').ok).toBe(false);
  });

  test('historySources offers the owner’s home and each ferret home as read-only trees, a linked home as nothing', async () => {
    const { harness } = build();
    await mkdir(join(HISTORY, 'projects/p'), { recursive: true });
    await Bun.write(join(HISTORY, 'projects/p/c-1.jsonl'), '0123456789');
    await mkdir(join(AGENT_HOMES(), 'scout', 'projects/q'), { recursive: true });
    await Bun.write(join(AGENT_HOMES(), 'scout', 'projects/q/c-2.jsonl'), 'abcdef');
    await mkdir(join(fixture, 'pool'), { recursive: true });
    await mkdir(join(AGENT_HOMES(), 'pooled'), { recursive: true });
    await symlink(join(fixture, 'pool'), join(AGENT_HOMES(), 'pooled', 'projects'));

    const sources = await harness.historySources();

    expect(sources.map(source => [source.kind, source.label])).toEqual(
      expect.arrayContaining([
        ['computer', 'owner'],
        ['ferret-home', 'scout'],
      ]),
    );
    const owner = sources.find(source => source.kind === 'computer');
    const scout = sources.find(source => source.label === 'scout');
    const pooled = sources.find(source => source.label === 'pooled');
    expect((await owner?.files.entries('projects/p'))?.map(entry => [entry.name, entry.kind, entry.size])).toEqual([
      ['c-1.jsonl', 'file', 10],
    ]);
    expect(new TextDecoder().decode(await owner?.files.read('projects/p/c-1.jsonl', 2, 4))).toBe('2345');
    expect(await scout?.files.stat('projects/q/c-2.jsonl')).toMatchObject({ size: 6 });
    // A home whose history is a link lists nothing here (a pool lists it once), and the seam has no way to write.
    expect(await pooled?.files.entries('projects')).toEqual([]);
    expect(Object.keys(owner?.files ?? {}).sort()).toEqual(['entries', 'read', 'stat']);
  });

  describe('hostHistory', () => {
    const configWith = (extra: Record<string, unknown>) => ({
      file: () => ({ searchPaths: [], permissionMode: 'auto', ...extra }),
      collection: () => new Map(),
    });
    const seedHost = async () => {
      await mkdir(join(HISTORY, 'projects/p'), { recursive: true });
      await Bun.write(join(HISTORY, 'projects/p/c-1.jsonl'), `${JSON.stringify({ cwd: '/work' })}\n`);
      await mkdir(join(AGENT_HOMES(), 'scout', 'projects/q'), { recursive: true });
      await Bun.write(join(AGENT_HOMES(), 'scout', 'projects/q/c-2.jsonl'), 'abcdef');
    };

    test('hostHistory: false lists no host conversation and offers no owner source; ferret homes stay', async () => {
      const { harness } = build({ config: configWith({ hostHistory: false }) });
      await seedHost();
      expect(await harness.conversations.list(undefined)).toEqual([]);
      expect(await harness.conversations.list(spec().folder)).toEqual([]);
      const sources = await harness.historySources();
      expect(sources.some(source => source.kind === 'computer')).toBe(false);
      expect(sources.map(source => [source.kind, source.label])).toEqual(
        expect.arrayContaining([['ferret-home', 'scout']]),
      );
    });

    test('hostHistory: false refuses to copy a host conversation into the pool, and leaves the host file as it was', async () => {
      const { harness } = build({ config: configWith({ hostHistory: false }) });
      await seedHost();
      const result = await harness.importConversation({ id: 'c-1', source: 'projects/p/c-1.jsonl' } as never);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).toContain('turned off');
      expect(await Bun.file(join(HISTORY, 'projects/p/c-1.jsonl')).text()).toBe(
        `${JSON.stringify({ cwd: '/work' })}\n`,
      );
    });

    test('hostHistory default (absent or true) is unchanged: host conversations and the owner source are listed', async () => {
      for (const extra of [{}, { hostHistory: true }]) {
        const { harness } = build({ config: configWith(extra) });
        await seedHost();
        expect((await harness.conversations.list(spec().folder)).map(item => item.id)).toEqual(['c-1']);
        const sources = await harness.historySources();
        expect(sources.map(source => source.kind)).toContain('computer');
      }
    });

    test('hostHistory is read at each call: turning it off after a listing empties the next one', async () => {
      let on = true;
      const { harness } = build({
        config: {
          file: () => ({ searchPaths: [], permissionMode: 'auto', hostHistory: on }),
          collection: () => new Map(),
        },
      });
      await seedHost();
      expect((await harness.conversations.list(undefined)).length).toBe(1);
      on = false;
      expect(await harness.conversations.list(undefined)).toEqual([]);
    });

    describe('fails closed on a file that cannot be read (the live config port)', () => {
      const home = '/home/fy-claude-history';
      const live = async (initial: string) => {
        const fs = createMemoryHostFs();
        const files = createConfigFiles({
          home,
          fs,
          clock: { nowMs: () => 1_000_000, after: () => () => undefined, every: () => () => undefined },
          log: quietLog,
          binary: 'fy',
          defs: [{ plugin: 'claude-code', def: CLAUDE_CODE_CONFIG }],
        });
        const path = `${home}/config/harness-claude-code.yaml`;
        fs.seed(path, initial);
        await files.reload();
        return { fs, files, path, port: files.port('claude-code') };
      };

      test('a file that turns invalid after hostHistory was on: new and already-issued sources read nothing', async () => {
        const service = await live('hostHistory: true\n');
        const { harness } = build({ config: service.port as never });
        await seedHost();
        const issued = (await harness.historySources()).find(source => source.kind === 'computer')!.files;
        expect((await issued.entries('projects/p')).length).toBe(1);
        expect((await harness.conversations.list(undefined)).length).toBe(1);
        // A key the schema refuses: the file is invalid, and the port still hands back the last accepted `true`.
        service.fs.seed(service.path, 'hostHistory: true\nbogusKey: 1\n');
        await service.files.reload();
        expect(service.port.fileState(CLAUDE_CODE_CONFIG).state).toBe('invalid');
        expect(service.port.file(CLAUDE_CODE_CONFIG as never)).toMatchObject({ hostHistory: true });
        expect(await issued.entries('projects/p')).toEqual([]);
        expect(await issued.stat('projects/p/c-1.jsonl')).toBeUndefined();
        expect(await issued.read('projects/p/c-1.jsonl', 0, 64)).toBeUndefined();
        expect(await harness.conversations.list(undefined)).toEqual([]);
        expect((await harness.historySources()).some(source => source.kind === 'computer')).toBe(false);
        expect((await harness.importConversation({ id: 'c-1', source: 'projects/p/c-1.jsonl' } as never)).ok).toBe(
          false,
        );
      });

      test('a file that is unreadable (oversized), with no accepted version, reads nothing', async () => {
        const service = await live('');
        const { harness } = build({ config: service.port as never });
        await seedHost();
        expect((await harness.conversations.list(undefined)).length).toBe(1);
        service.fs.seed(service.path, '#'.repeat(300_000));
        await service.files.reload();
        expect(service.port.fileState(CLAUDE_CODE_CONFIG).state).toBe('invalid');
        expect(await harness.conversations.list(undefined)).toEqual([]);
        expect((await harness.historySources()).some(source => source.kind === 'computer')).toBe(false);
      });

      test('repairing the file turns it back on; an absent file is the default (on)', async () => {
        const service = await live('hostHistory: true\nbogusKey: 1\n');
        const { harness } = build({ config: service.port as never });
        await seedHost();
        expect(await harness.conversations.list(undefined)).toEqual([]);
        service.fs.seed(service.path, 'hostHistory: true\n');
        await service.files.reload();
        expect((await harness.conversations.list(undefined)).length).toBe(1);
      });

      test('a state that cannot be asked is off', async () => {
        const { harness } = build({
          config: {
            fileState: () => {
              throw new Error('no state');
            },
            file: () => ({ searchPaths: [], permissionMode: 'auto', hostHistory: true }),
            collection: () => new Map(),
          },
        });
        await seedHost();
        expect(await harness.conversations.list(undefined)).toEqual([]);
      });
    });

    test('an owner source issued while hostHistory was on refuses list, stat and read once it is turned off', async () => {
      let on = true;
      const { harness } = build({
        config: {
          file: () => ({ searchPaths: [], permissionMode: 'auto', hostHistory: on }),
          collection: () => new Map(),
        },
      });
      await seedHost();
      const owner = (await harness.historySources()).find(source => source.kind === 'computer');
      expect(owner).toBeDefined();
      const files = owner!.files;
      expect((await files.entries('projects/p')).map(entry => entry.name)).toEqual(['c-1.jsonl']);
      expect((await files.stat('projects/p/c-1.jsonl'))?.size).toBeGreaterThan(0);
      expect(new TextDecoder().decode(await files.read('projects/p/c-1.jsonl', 0, 64))).toContain('/work');
      on = false;
      expect(await files.entries('projects/p')).toEqual([]);
      expect(await files.entries('projects')).toEqual([]);
      expect(await files.stat('projects/p/c-1.jsonl')).toBeUndefined();
      expect(await files.read('projects/p/c-1.jsonl', 0, 64)).toBeUndefined();
      on = true;
      expect((await files.entries('projects/p')).length).toBe(1);
    });
  });

  test('S41 conversation discovery refuses a history symlink that leaves its root', async () => {
    const { harness } = build();
    await mkdir(join(fixture, 'outside'), { recursive: true });
    await Bun.write(join(fixture, 'outside/other.jsonl'), JSON.stringify({ cwd: '/work' }));
    await mkdir(join(HISTORY, 'projects'), { recursive: true });
    await symlink(join(fixture, 'outside'), join(HISTORY, 'projects/escape'));
    expect(await harness.conversations.list()).toEqual([]);
  });

  test('binds transcript and usage to the resumed id and encoded cwd, even after a daemon restart', async () => {
    const { harness, writeHome } = build();
    const record = (id: string) =>
      JSON.stringify({
        type: 'assistant',
        uuid: id,
        timestamp: T,
        message: { content: [{ type: 'text', text: id }], usage: { input_tokens: 7, output_tokens: 2 } },
      });
    await writeHome('projects/-work-repo-a/older.jsonl', record('ours'));
    await utimes(join(HOME, 'projects/-work-repo-a/older.jsonl'), 1, 1);
    await writeHome('projects/-work-repo-a/newer.jsonl', record('other-id'));
    await writeHome('projects/wrong-cwd/older.jsonl', record('wrong-cwd'));
    await harness.resume(spec({ folder: '/work/repo.a' }), runner({}), { names: [] } as never, 'older');
    expect((await harness.transcript.read(FERRET)).map(entry => entry.id)).toEqual(['ours']);
    const restarted = build().harness;
    expect((await restarted.transcript.read(FERRET)).map(entry => entry.id)).toEqual(['ours']);
    expect((await restarted.usage.turns(FERRET)).map(turn => turn.inputTokens)).toEqual([7]);
    await restarted.start(spec({ folder: '/work/repo.a' }), runner({}), { names: [] } as never);
    expect(await restarted.transcript.read(FERRET)).toEqual([]);
    expect(await restarted.usage.turns(FERRET)).toEqual([]);
  });

  test('S45 refuses invalid conversation ids at resume and when recovering a persisted association', async () => {
    const { harness, writeHome } = build();
    for (const id of ['../other', '/other', '_first', 'a'.repeat(129), '']) {
      await expect(harness.resume(spec(), runner({}), { names: [] } as never, id)).rejects.toThrow('S45');
      await writeHome('conversation.json', JSON.stringify({ format: 1, id, cwd: '/work' }));
      expect(await harness.transcript.read(FERRET)).toEqual([]);
    }
    await writeHome('conversation.json', '{broken');
    expect(await harness.transcript.read(FERRET)).toEqual([]);
  });

  test('discover finds claude and its version without reading any sign-in file', async () => {
    expect(await build().harness.discover()).toEqual({ found: true, binary: '/opt/bin/claude', version: '2.1.220' });
    expect((await build({ located: false }).harness.discover()).found).toBe(false);
  });

  test('prepareHome writes instructions, settings and MCP inside the ferret home and nowhere else', async () => {
    const { harness } = build();

    const plan = await harness.prepareHome(spec({ effort: 'high' }));

    expect(plan.files.every(path => path.startsWith(`${HOME}/`))).toBe(true);
    expect(plan.files.length).toBe(6);
    expect(await readFile(join(HOME, 'CLAUDE.md'), 'utf8')).toContain('Be brief.');
  });

  test('a settings item reaches the Claude home: its env rides settings.json and a secret stays the reference it is written as', async () => {
    const { harness } = build({
      config: {
        file: () => ({ searchPaths: [], permissionMode: 'auto' }),
        collection: definition =>
          definition === CLAUDE_CODE_SETTINGS
            ? new Map([['guard', { settings: { env: { LOG: '1', GUARD: '${secret:GUARD_VALUE}' } } }]])
            : new Map(),
      },
    });

    await harness.prepareHome(spec());

    const settings = JSON.parse(await readFile(join(HOME, 'settings.json'), 'utf8')) as {
      env: Record<string, string>;
    };
    expect(settings.env).toEqual({ LOG: '1', GUARD: '${secret:GUARD_VALUE}' });
  });

  test('B02 only the settings and hooks the launching runtime’s profile selects reach its home; the rest stay out', async () => {
    const config = {
      file: () => ({ searchPaths: [], permissionMode: 'auto' }),
      collection: (definition: unknown) =>
        definition === CLAUDE_CODE_SETTINGS
          ? new Map([
              ['guard', { settings: { env: { LOG: '1' } } }],
              ['other', { settings: { env: { OTHER: '1' } } }],
            ])
          : definition === CLAUDE_CODE_HOOKS
            ? new Map([
                ['audit', { hooks: { PostToolUse: [{ command: 'echo audit' }] } }],
                ['unselected', { hooks: { PreToolUse: [{ command: 'echo nope' }] } }],
              ])
            : new Map(),
    };
    const asked: (string | undefined)[] = [];
    const { harness } = build({
      config,
      selected: async runtime => {
        asked.push(runtime);
        return { settings: new Set(['guard']), hooks: new Set(['audit']) };
      },
    });

    await harness.prepareHome(spec({ runtime: 'work' }));

    const settings = JSON.parse(await readFile(join(HOME, 'settings.json'), 'utf8')) as {
      env?: Record<string, string>;
      hooks?: Record<string, unknown>;
    };
    expect(asked).toEqual(['work']);
    expect(settings.env).toEqual({ LOG: '1' });
    expect(Object.keys(settings.hooks ?? {})).toEqual(['PostToolUse']);
  });

  test('B02 a runtime whose profile selects none gets none of the machine’s settings or hooks', async () => {
    const { harness } = build({
      config: {
        file: () => ({ searchPaths: [], permissionMode: 'auto' }),
        collection: definition =>
          definition === CLAUDE_CODE_SETTINGS
            ? new Map([['guard', { settings: { env: { LOG: '1' } } }]])
            : definition === CLAUDE_CODE_HOOKS
              ? new Map([['audit', { hooks: { PostToolUse: [{ command: 'echo audit' }] } }]])
              : new Map(),
      },
      selected: async () => ({ settings: new Set(), hooks: new Set() }),
    });

    await harness.prepareHome(spec({ runtime: 'bare' }));

    const settings = JSON.parse(await readFile(join(HOME, 'settings.json'), 'utf8')) as Record<string, unknown>;
    expect(settings.env).toBeUndefined();
    expect(settings.hooks).toBeUndefined();
  });

  describe(".claude.json is merged at every launch, never replaced (today's wrapper seed)", () => {
    const claudeJson = () => join(HOME, '.claude.json');
    type Document = Record<string, unknown> & { projects: Record<string, Record<string, unknown>> };
    const document = async () => JSON.parse(await readFile(claudeJson(), 'utf8')) as Document;
    const project = (doc: Document, root: string): Record<string, unknown> => doc.projects[root] ?? {};
    const approvals = (roots: ReturnType<typeof build>['roots']) =>
      new ClaudeProjectApprovals(
        ferret => roots.root('agent-homes', { ferret, subfolder: ferret }),
        () => roots.root('agent-homes'),
      );

    test('a project server disabled in Claude stays disabled across three launches', async () => {
      const { harness, roots } = build();
      const ask = async () =>
        await approvals(roots).approvedProjectServers({ ferret: FERRET, root: '/work', servers: ['docs', 'tracker'] });

      await harness.prepareHome(spec());
      // Session 1: the person approves one server and disables the other inside Claude, which writes them here.
      const first = await document();
      project(first, '/work').enabledMcpjsonServers = ['docs'];
      project(first, '/work').disabledMcpjsonServers = ['tracker'];
      await writeFile(claudeJson(), JSON.stringify(first));

      for (const launch of [2, 3, 4]) {
        await harness.prepareHome(spec());
        const now = await document();
        expect([launch, project(now, '/work').disabledMcpjsonServers]).toEqual([launch, ['tracker']]);
        expect(await ask()).toEqual({ state: 'read', servers: { docs: 'approved', tracker: 'disabled' } });
      }
    });

    test('the trust key and the fixed keys are set, and every other key is kept', async () => {
      const { harness } = build();
      await writeFile(
        claudeJson(),
        JSON.stringify({
          userID: 'fake-user-id',
          hasCompletedOnboarding: false,
          projects: { '/work': { allowedTools: ['Bash'] }, '/elsewhere': { enabledMcpjsonServers: ['x'] } },
        }),
      );

      const plan = await harness.prepareHome(spec());

      const now = await document();
      expect(now.userID).toBe('fake-user-id');
      expect(now.hasCompletedOnboarding).toBe(true);
      expect(now.projects['/work']).toEqual({
        allowedTools: ['Bash'],
        hasTrustDialogAccepted: true,
      });
      expect(now.projects['/elsewhere']).toEqual({ enabledMcpjsonServers: ['x'] });
      expect(plan.files as readonly string[]).toContain(claudeJson());
    });

    test('an already-seeded document is not rewritten', async () => {
      const { harness } = build();
      await harness.prepareHome(spec());
      const plan = await harness.prepareHome(spec());
      expect(plan.files as readonly string[]).not.toContain(claudeJson());
      expect(plan.files.length).toBe(5);
    });

    test('a .claude.json that is not JSON is left as it is, and the approvals read then answers unreadable', async () => {
      const { harness, roots } = build();
      await writeFile(claudeJson(), '{"projects": {"/work": {"disabledMcpjsonServers": ["tracker"]');

      const plan = await harness.prepareHome(spec());

      expect(await readFile(claudeJson(), 'utf8')).toBe(
        '{"projects": {"/work": {"disabledMcpjsonServers": ["tracker"]',
      );
      expect(plan.files as readonly string[]).not.toContain(claudeJson());
      const answer = await approvals(roots).approvedProjectServers({
        ferret: FERRET,
        root: '/work',
        servers: ['tracker'],
      });
      expect(answer.state).toBe('unreadable');
    });

    test('a .claude.json linked out of the home is refused before it is read or written', async () => {
      const { harness } = build();
      await writeFile(join(fixture, 'outside.json'), '{"outside":true}');
      await symlink(join(fixture, 'outside.json'), claudeJson());
      await expect(harness.prepareHome(spec())).rejects.toThrow();
      expect(await readFile(join(fixture, 'outside.json'), 'utf8')).toBe('{"outside":true}');
    });
  });

  test('start runs claude in the home with a session id the daemon assigned, and remembers the pane', async () => {
    const { harness, panes } = build();
    const started: { command?: readonly string[]; cwd?: string } = {};

    const result = await harness.start(spec({ model: 'claude-opus-5-5' }), runner(started), { names: [] } as never);

    expect(result.ok && result.value.harnessConversation).toBe('conv-1');
    expect(started.cwd).toBe('/work');
    expect(started.command?.slice(0, 12)).toEqual([
      'env',
      '-u',
      'CLAUDE_CODE_CHILD_SESSION',
      `CLAUDE_CONFIG_DIR=${HOME}`,
      'DISABLE_AUTOUPDATER=1',
      'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1',
      'CLAUDE_CODE_AUTH_FAIL_EXIT_MS=120000',
      API_KEY_SEED_SHELL,
      '-c',
      API_KEY_SEED_SCRIPT,
      API_KEY_SEED_NAME,
      '/opt/bin/claude',
    ]);
    expect(started.command).toContain('--session-id');
    expect(started.command?.slice(-2)).toEqual(['--model', 'claude-opus-5-5']);
    expect(panes.require(FERRET)).toBe('%7');
  });

  describe('a Claude 1-year token login, through the real lifecycle start (security review 2, MED 1 + LOW 1)', () => {
    /** A runner that keeps the WHOLE spec it was asked to start. */
    const recording = () => {
      const specs: Record<string, any>[] = [];
      const recorder = {
        key: 'tmux',
        start: async (run: Record<string, any>) => {
          specs.push(run);
          return ok({ handle: '%7', startedAt: T });
        },
        stop: async () => {},
      } as unknown as Runner;
      return { specs, recorder };
    };
    const overlayOf = async () => JSON.parse(await readFile(join(HOME, HOME_FILES.overlay), 'utf8'));

    test('the hand-off name in the launch environment gives the scrub, the fd script and the full overlay pins', async () => {
      const { harness } = build({ hasProc: async () => true });
      const { specs, recorder } = recording();
      const result = await harness.start(spec(), recorder, { names: [CLAUDE_TOKEN_HANDOFF_ENV] } as never);
      expect(result.ok).toBe(true);
      expect(specs).toHaveLength(1);
      expect(specs[0]?.sessionScrub).toEqual([CLAUDE_TOKEN_HANDOFF_ENV]);
      expect(specs[0]?.command.join('\n')).toContain(TOKEN_FD_SCRIPT);
      const overlay = await overlayOf();
      expect(overlay.env).toEqual(TOKEN_LAUNCH_SETTINGS_ENV);
      expect(overlay.apiKeyHelper).toBe('');
      expect(overlay).toMatchObject(TOKEN_LAUNCH_SETTINGS_KEYS);
    });

    test('with no hand-off name none of the three is present', async () => {
      const { harness } = build({ hasProc: async () => true });
      const { specs, recorder } = recording();
      const result = await harness.start(spec(), recorder, { names: [] } as never);
      expect(result.ok).toBe(true);
      expect(specs[0]).not.toHaveProperty('sessionScrub');
      expect(specs[0]?.command.join('\n')).not.toContain(TOKEN_FD_SCRIPT);
      const overlay = await overlayOf();
      expect(overlay.env).toBeUndefined();
      expect(overlay.apiKeyHelper).toBeUndefined();
    });

    for (const [label, hasProc] of [
      ['a host that says it has no /proc', async () => false],
      ['a harness that was never told', undefined],
    ] as const) {
      test(`${label}: the token launch is refused before the runner starts and before any file is written`, async () => {
        const { harness } = build(hasProc === undefined ? {} : { hasProc });
        const { specs, recorder } = recording();
        const result = await harness.start(spec(), recorder, { names: [CLAUDE_TOKEN_HANDOFF_ENV] } as never);
        expect(result).toEqual({ ok: false, error: 'unavailable' });
        expect(specs).toEqual([]);
        expect(await readdir(HOME)).toEqual([]);
      });
    }

    test('a launch without the hand-off name never asks about /proc', async () => {
      const { harness } = build({
        hasProc: async () => {
          throw new Error('asked');
        },
      });
      const { recorder } = recording();
      expect((await harness.start(spec(), recorder, { names: [] } as never)).ok).toBe(true);
    });
  });

  test('stop forgets only this ferret’s pane, even when the runner refuses to stop', async () => {
    const { harness, panes } = build();
    panes.remember(FERRET, '%7');
    panes.remember('f2' as FerretId, '%8');
    const refusing = {
      key: 'tmux',
      stop: async () => Promise.reject(new Error('tmux went away')),
    } as unknown as Runner;

    await expect(harness.stop(FERRET, '%7' as never, refusing, 'now')).rejects.toThrow('tmux went away');

    expect(() => panes.require(FERRET)).toThrow();
    expect(panes.require('f2' as FerretId)).toBe('%8');
  });

  describe('the settings items’ launch flags (any flag, owner decision ^A525)', () => {
    const withItems = (items: ReadonlyMap<string, unknown>) =>
      build({
        config: {
          file: () => ({ searchPaths: [], permissionMode: 'auto' }),
          collection: definition => (definition === CLAUDE_CODE_SETTINGS ? items : new Map()),
        },
      });
    const items = new Map<string, unknown>([
      ['b-tools', { settings: {}, flags: ['--add-dir', '/data', '--some-future-flag'] }],
      ['a-risky', { settings: {}, flags: ['--dangerously-skip-permissions', '--session-id', 'evil', '--verbose'] }],
    ]);

    test('a start and a resume pass them as one word per flag in item name order, ahead of the launch’s own flags', async () => {
      const { harness } = withItems(items);
      const started: { command?: readonly string[] } = {};
      const resumed: { command?: readonly string[] } = {};

      await harness.start(spec({ model: 'claude-opus-5-5' }), runner(started), { names: [] } as never);
      await harness.resume(spec(), runner(resumed), { names: [] } as never, 'conv-9');

      for (const command of [started.command ?? [], resumed.command ?? []]) {
        const at = command.indexOf('/opt/bin/claude');
        expect(command.slice(at + 1, at + 4)).toEqual(['--verbose', '--add-dir=/data', '--some-future-flag']);
        expect(command.indexOf('--some-future-flag')).toBeLessThan(command.indexOf('--settings'));
      }
    });

    test('lose to the launch on the permission mode and the conversation: those flags never reach the argv', async () => {
      const { harness } = withItems(items);
      const started: { command?: readonly string[] } = {};

      await harness.start(spec(), runner(started), { names: [] } as never);
      const command = started.command ?? [];

      expect(command).not.toContain('--dangerously-skip-permissions');
      expect(command).not.toContain('evil');
      expect(command.filter(argument => argument === '--session-id')).toEqual(['--session-id']);
      expect(command[command.indexOf('--session-id') + 1]).toBe('conv-1');
      expect(command[command.indexOf('--permission-mode') + 1]).toBe('auto');
    });

    test('change the launch record, so a ferret launched before the flag was added reads as drifted', async () => {
      const live = new Map<string, unknown>([['b-tools', { settings: {}, flags: ['--verbose'] }]]);
      const { harness } = withItems(live);
      await harness.start(spec(), runner({}), { names: [] } as never);
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });

      live.set('b-tools', { settings: {}, flags: ['--verbose', '--debug'] });

      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'drifted', sections: ['settings'] });
    });
  });

  test('a start and a resume turn the spec’s readable folders into one read-only allowance each, and nothing more', async () => {
    // Arrange: the folders Ferrets hands for this ferret's own session (LaunchSpec.readable).
    const { harness } = build();
    const own = '/fy/state/ferrets/sessions/f1';
    const readable = [`${own}/turns`, `${own}/channel`, `${own}/attachments`];
    const started: { command?: readonly string[] } = {};
    const resumed: { command?: readonly string[] } = {};

    // Act
    await harness.start(spec({ readable }), runner(started), { names: [] } as never);
    // A resume launches through the runner's start too, with `--resume`.
    await harness.resume(spec({ readable }), runner(resumed), { names: [] } as never, 'conv-1');

    // Assert: today's spelling, one per folder, on both; never the session folder itself (environment.json).
    const expected = readable.map(folder => `--allowedTools=Read(/${folder}/**)`);
    for (const command of [started.command, resumed.command])
      expect(command?.filter(argument => argument.includes('allowedTools'))).toEqual(expected);
    expect(resumed.command).toContain('--resume');
    expect(started.command?.some(argument => argument === `--allowedTools=Read(/${own}/**)`)).toBe(false);
  });

  test('the runner is handed an argv that never carries the API key or its tail', async () => {
    const { harness } = build();
    const fakeKey = `sk-ant-fake-${'0'.repeat(28)}`;
    // The environment is opaque to the harness (Vault opens it in the child); a value placed in it must not surface.
    const env = { names: ['ANTHROPIC_API_KEY'], ANTHROPIC_API_KEY: fakeKey } as never;
    for (const run of [
      async (r: Runner) => await harness.start(spec(), r, env),
      async (r: Runner) => await harness.resume(spec(), r, env, 'older-conversation'),
    ]) {
      const started: { command?: readonly string[] } = {};
      await run(runner(started));
      const argv = started.command ?? [];
      expect(argv.length > 0).toBe(true);
      expect(argv.some(word => word.includes(fakeKey.slice(-20)))).toBe(false);
      expect(argv.some(word => word.includes('ANTHROPIC_API_KEY='))).toBe(false);
    }
  });

  test('resume names the harness conversation, not a new one', async () => {
    const { harness } = build();
    const started: { command?: readonly string[] } = {};

    await harness.resume(spec(), runner(started), { names: [] } as never, 'older-conversation');

    expect(started.command).toContain('--resume');
    expect(started.command).toContain('older-conversation');
    expect(started.command).not.toContain('--session-id');
  });

  describe('hasConversation: false ONLY when the id is in no projects folder of this ferret home', () => {
    /** Claude's own spelling of a folder name: every non-alphanumeric character as `-`. */
    const spelled = (folder: string) => folder.replaceAll(/[^a-zA-Z0-9]/gu, '-');

    test('no projects folder, or the id in none of its folders: proved absent (a converted ferret)', async () => {
      const { harness, writeHome } = build();
      expect(await harness.hasConversation(spec({ folder: '/work/repo.a' }), 'older')).toBe(false);
      await writeHome('projects/-work-other/another.jsonl', '{}\n');
      expect(await harness.hasConversation(spec({ folder: '/work/repo.a' }), 'older')).toBe(false);
    });

    test('found under Ferretry’s own spelling of the folder: true', async () => {
      const { harness, writeHome } = build();
      await writeHome('projects/-work-repo-a/older.jsonl', '{}\n');
      expect(await harness.hasConversation(spec({ folder: '/work/repo.a' }), 'older')).toBe(true);
    });

    test('a folder reached through a link: Claude keys by the REAL path, so the id found there is never “absent”', async () => {
      // `/work/linked` is a link to `/real/place`; Claude's cwd is the physical folder, so it wrote under that spelling.
      const { harness, writeHome } = build();
      await writeHome(`projects/${spelled('/real/place')}/older.jsonl`, '{}\n');
      expect(await harness.hasConversation(spec({ folder: '/work/linked' }), 'older')).toBeUndefined();
    });

    test('a folder whose spelling is over 200 characters: Claude shortens it with a hash, so found there is never “absent”', async () => {
      const long = `/work/${'deep/'.repeat(45)}repo`;
      expect(spelled(long).length).toBeGreaterThan(200);
      const { harness, writeHome } = build();
      await writeHome(`projects/${spelled(long).slice(0, 200)}-1a2b3c4d/older.jsonl`, '{}\n');
      expect(await harness.hasConversation(spec({ folder: long }), 'older')).toBeUndefined();
    });

    test('a link among the project folders, or projects that is not a folder, proves nothing', async () => {
      const linked = build();
      await mkdir(join(HOME, 'projects'), { recursive: true });
      await symlink(join(fixture, 'elsewhere'), join(HOME, 'projects/-work-linked'));
      expect(await linked.harness.hasConversation(spec(), 'older')).toBeUndefined();
      await rm(join(HOME, 'projects'), { recursive: true });
      await writeFile(join(HOME, 'projects'), 'not a folder');
      expect(await linked.harness.hasConversation(spec(), 'older')).toBeUndefined();
      await rm(join(HOME, 'projects'));
      await mkdir(join(HOME, 'projects'));
      // A plain file beside the folders is not a folder Claude keeps conversations in: skipped, still proved absent.
      await writeFile(join(HOME, 'projects', 'stray.txt'), '');
      expect(await linked.harness.hasConversation(spec(), 'older')).toBe(false);
    });

    test('more project folders than it lists proves nothing', async () => {
      const { harness } = build();
      for (let n = 0; n <= 1_000; n += 1) await mkdir(join(HOME, 'projects', `-work-${n}`), { recursive: true });
      expect(await harness.hasConversation(spec(), 'older')).toBeUndefined();
    });

    test('an id that is not one plain name, a path the root refuses, or a root that throws: undefined, never false', async () => {
      expect(await build().harness.hasConversation(spec(), '../x')).toBeUndefined();
      const refusing = (refuse: (relative: string) => boolean) =>
        ({
          root: () => ({
            resolve: (relative: string) =>
              refuse(relative) ? { ok: false, error: 'outside' } : { ok: true, value: `/fenced/${relative}` },
            lstat: async (path: string) => (path === '/fenced/projects' ? { kind: 'directory' } : undefined),
            entries: async () => [{ name: '-work', kind: 'directory' }],
          }),
        }) as unknown as ReturnType<typeof rootsPortFor>;
      // The projects folder itself refused.
      expect(
        await build({ roots: refusing(relative => relative === 'projects') }).harness.hasConversation(spec(), 'older'),
      ).toBeUndefined();
      // A conversation file inside a listed folder refused.
      expect(
        await build({ roots: refusing(relative => relative.endsWith('.jsonl')) }).harness.hasConversation(
          spec(),
          'older',
        ),
      ).toBeUndefined();
      const throwing = {
        root: () => {
          throw new Error('the agent-homes root is unavailable');
        },
      } as unknown as ReturnType<typeof rootsPortFor>;
      expect(await build({ roots: throwing }).harness.hasConversation(spec(), 'older')).toBeUndefined();
    });
  });

  test('start says unavailable, and starts nothing, when claude is not there', async () => {
    const started: { command?: readonly string[] } = {};

    const result = await build({ located: false }).harness.start(spec(), runner(started), { names: [] } as never);

    expect(result.ok).toBe(false);
    expect(started.command).toBeUndefined();
  });

  test('deliver types the message into the pane once per message id', async () => {
    const { harness, tmux } = build();

    const first = await harness.deliver(FERRET, '%7' as never, { id: 'm1', text: 'hello' } as never);
    const again = await harness.deliver(FERRET, '%7' as never, { id: 'm1', text: 'hello' } as never);

    expect(first).toEqual({ status: 'delivered', id: 'm1' });
    expect(again).toEqual({ status: 'delivered', id: 'm1' });
    expect(tmux).toEqual([
      ['send-keys', '-t', '%7', '-l', '--', 'hello'],
      ['send-keys', '-t', '%7', 'Enter'],
    ]);
  });

  test('deliver is refused, with tmux words, when the pane cannot be typed into', async () => {
    const { harness } = build({ tmux: () => 1 });

    const result = await harness.deliver(FERRET, '%7' as never, { id: 'm2', text: 'x' } as never);

    expect(result.status).toBe('refused');
  });

  test('a ferret with no conversation has an empty transcript, not an error', async () => {
    expect(await build().harness.transcript.read(FERRET)).toEqual([]);
  });

  test('the transcript is read from its assigned conversation in the home, masked as it leaves', async () => {
    const { harness, writeHome } = build();
    await harness.start(spec(), runner({}), { names: [] } as never);
    await writeHome(
      'projects/-work/conv-1.jsonl',
      `${JSON.stringify({ type: 'user', uuid: 'u1', timestamp: T, message: { content: 'my SECRET here' } })}\n${JSON.stringify(
        {
          type: 'assistant',
          uuid: 'a1',
          timestamp: T,
          message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 3, output_tokens: 1 } },
        },
      )}`,
    );

    const entries = await harness.transcript.read(FERRET);

    expect(JSON.stringify(entries)).not.toContain('SECRET');
    expect(entries.length).toBe(2);
  });

  test('CORE-4c-3: the transcript through textAsync equals the sync text on a planted secret, and the 8 MiB window never asks the sync text for a large one (cap MAX_TRANSCRIPT_BYTES 8 MiB, transcript.ts)', async () => {
    const records = (filler: string) =>
      [
        JSON.stringify({ type: 'user', uuid: 'u1', timestamp: T, message: { content: `my ${SECRET} here ${filler}` } }),
        JSON.stringify({
          type: 'assistant',
          uuid: 'a1',
          timestamp: T,
          message: {
            content: [{ type: 'text', text: `${SECRET} again` }],
            usage: { input_tokens: 3, output_tokens: 1 },
          },
        }),
      ].join('\n');
    const gauges = { sync: { big: 0, sliced: 0 }, sliced: { big: 0, sliced: 0 } };
    const small = build({ redaction: standIn(gauges.sync, false) });
    const sliced = build({ redaction: standIn(gauges.sliced, true) });
    for (const w of [small, sliced]) {
      await w.harness.start(spec(), runner({}), { names: [] } as never);
      await w.writeHome('projects/-work/conv-1.jsonl', records('plain words'));
    }
    const old = await small.harness.transcript.read(FERRET);
    const entries = await sliced.harness.transcript.read(FERRET);
    expect(entries).toEqual(old);
    expect(JSON.stringify(entries)).not.toContain(SECRET);
    expect(JSON.stringify(entries)).toContain(MASKED);
    expect(gauges.sliced.sliced).toBeGreaterThan(0);

    // The window's worst case: one 7 MiB text in a window that is cut at 8 MiB.
    await sliced.writeHome('projects/-work/conv-1.jsonl', records('y'.repeat(7 * 1024 * 1024)));
    await sliced.harness.transcript.read(FERRET);
    expect(gauges.sliced.big).toBe(0);
  }, 60_000);

  test('E4 a read after an entry id the transcript no longer holds returns nothing, never the whole conversation', async () => {
    const { harness, writeHome } = build();
    await harness.start(spec(), runner({}), { names: [] } as never);
    const record = (id: string) =>
      JSON.stringify({ type: 'assistant', uuid: id, timestamp: T, message: { content: [{ type: 'text', text: id }] } });
    await writeHome('projects/-work/conv-1.jsonl', ['a1', 'a2', 'a3'].map(record).join('\n'));

    // A known id pages on from it (and `limit` still bounds the page); an id compaction dropped is a cursor that is gone.
    expect((await harness.transcript.read(FERRET, 'a1')).map(entry => entry.id)).toEqual(['a2', 'a3']);
    expect((await harness.transcript.read(FERRET, 'a1', 1)).map(entry => entry.id)).toEqual(['a2']);
    expect((await harness.transcript.read(FERRET, 'a3')).map(entry => entry.id)).toEqual([]);
    expect((await harness.transcript.read(FERRET, 'dropped-by-compaction')).map(entry => entry.id)).toEqual([]);
  });

  test('U5 the transcript stamp and tail name only the assigned conversation, and carry no text', async () => {
    const { harness, writeHome } = build();
    expect(await harness.transcriptStamp(FERRET)).toBeUndefined();
    expect(await harness.transcriptTail(FERRET, 10)).toEqual({ kind: 'unresolved' });

    await harness.start(spec(), runner({}), { names: [] } as never);
    await writeHome(
      'projects/-work/conv-1.jsonl',
      `${JSON.stringify({ type: 'user', uuid: 'u1', timestamp: T, message: { content: 'my SECRET here' } })}\n${JSON.stringify(
        {
          type: 'assistant',
          uuid: 'a1',
          timestamp: T,
          message: {
            id: 'm1',
            content: [{ type: 'text', text: 'SECRET reply' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 3, output_tokens: 1 },
          },
        },
      )}\n`,
    );

    const stamp = await harness.transcriptStamp(FERRET);
    expect(stamp?.file).toEndWith('conv-1.jsonl');
    expect(stamp?.size).toBeGreaterThan(0);
    const tail = await harness.transcriptTail(FERRET, 10);
    if (tail.kind !== 'read') throw new Error('the tail reads');
    expect(tail.records.map(record => record.kind)).toEqual(['message', 'message', 'usage', 'turn']);
    expect(JSON.stringify(tail)).not.toContain('SECRET');
  });

  test('the scratch folder is what the assigned conversation own transcript names, from its start or its end', async () => {
    const { harness, writeHome } = build();
    expect(await harness.scratchFolder(FERRET)).toBeUndefined();
    await harness.start(spec(), runner({}), { names: [] } as never);
    // No transcript yet, then one that names nothing.
    expect(await harness.scratchFolder(FERRET)).toBeUndefined();
    const line = (folder: string, extra: object = {}) =>
      JSON.stringify({
        type: 'attachment',
        attachment: { type: 'environment', snapshot: { scratchpadDirectory: folder } },
        ...extra,
      });
    await writeHome(
      'projects/-work/conv-1.jsonl',
      `${JSON.stringify({ type: 'user', uuid: 'u1', timestamp: T, message: { content: 'hi' } })}\n`,
    );
    expect(await harness.scratchFolder(FERRET)).toBeUndefined();
    // Stated at the start of a long conversation (beyond the tail window): found from the head.
    const filler = JSON.stringify({ type: 'user', uuid: 'u2', timestamp: T, message: { content: 'x'.repeat(1024) } });
    await writeHome(
      'projects/-work/conv-1.jsonl',
      `${line('/tmp/claude-1000/s/111111111111/scratchpad')}\n${Array.from({ length: 700 }, () => filler).join('\n')}\n`,
    );
    expect(await harness.scratchFolder(FERRET)).toEqual({
      conversation: 'conv-1',
      path: '/tmp/claude-1000/s/111111111111/scratchpad',
    });
    // Stated again later (and a copied parent line ignored): the newest statement wins.
    await writeHome(
      'projects/-work/conv-1.jsonl',
      `${line('/tmp/claude-1000/s/111111111111/scratchpad')}\n${line('/tmp/claude-1000/s/999999999999/scratchpad', { forkedFrom: {} })}\n${line('/tmp/claude-1000/s/222222222222/scratchpad')}\n`,
    );
    expect((await harness.scratchFolder(FERRET))?.path).toBe('/tmp/claude-1000/s/222222222222/scratchpad');
  });

  test('the tail follows a transcript that is appended to in place, and starts over for a cut or a swapped file', async () => {
    const { harness, writeHome } = build();
    await harness.start(spec(), runner({}), { names: [] } as never);
    const file = join(HOME, 'projects/-work/conv-1.jsonl');
    const message = (id: string) => JSON.stringify({ type: 'user', uuid: id, timestamp: T, message: { content: id } });
    const work = JSON.stringify({
      type: 'assistant',
      timestamp: T,
      message: { content: [{ type: 'tool_use', name: 'Bash' }] },
    });
    const done = JSON.stringify({
      type: 'assistant',
      timestamp: T,
      message: { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' },
    });
    const kinds = async () => {
      const tail = await harness.transcriptTail(FERRET, 50);
      return tail.kind === 'read' ? tail.records.map(record => record.kind) : tail.kind;
    };
    await writeHome('projects/-work/conv-1.jsonl', `${message('u1')}\n`);
    expect(await kinds()).toEqual(['message']);
    // Appended in place (the same file): the new records come, the old ones stay.
    await appendFile(file, `${work}\n`);
    expect(await kinds()).toEqual(['message', 'work']);
    // A line that is only half written is read as it stands (nothing yet) and finished by the next write.
    await appendFile(file, done.slice(0, 30));
    expect(await kinds()).toEqual(['message', 'work']);
    await appendFile(file, `${done.slice(30)}\n`);
    expect(await kinds()).toEqual(['message', 'work', 'message', 'turn']);
    // Cut shorter in place: it starts over and says what the shorter file says.
    await truncate(file, Buffer.byteLength(`${message('u1')}\n`));
    expect(await kinds()).toEqual(['message']);
    // Swapped for another file that is LARGER: the new file is what is read, not the old one grown.
    await rm(file);
    await writeFile(file, `${work}\n${work}\n${done}\n${message('u2')}\n`);
    expect(await kinds()).toEqual(['work', 'work', 'message', 'turn', 'message']);
  });

  test('the conversation a home names is remembered briefly, but the transcript is looked at on every ask', async () => {
    let at = 1_000;
    const { harness, writeHome } = build({ nowMs: () => at });
    await harness.start(spec(), runner({}), { names: [] } as never);
    const message = (id: string) => JSON.stringify({ type: 'user', uuid: id, timestamp: T, message: { content: id } });
    await writeHome('projects/-work/conv-1.jsonl', `${message('u1')}\n`);
    const first = await harness.transcriptStamp(FERRET);
    expect(first?.file).toEndWith('conv-1.jsonl');
    // Inside the moment: a transcript that grew is stamped with its new size (the stat is never remembered)...
    await appendFile(join(HOME, 'projects/-work/conv-1.jsonl'), `${message('u2')}\n`);
    at += 500;
    const grown = await harness.transcriptStamp(FERRET);
    expect(grown?.size).toBeGreaterThan(first?.size ?? 0);
    // ...and one that is removed is no transcript at once, not after the moment.
    await rm(join(HOME, 'projects/-work/conv-1.jsonl'));
    at += 100;
    expect(await harness.transcriptStamp(FERRET)).toBeUndefined();
    expect(await harness.transcriptTail(FERRET, 10)).toEqual({ kind: 'unresolved' });
  });

  test('the live runtime switch is the one Claude switch, handed to every ferret and held per none', () => {
    const { harness } = build();
    expect(harness.runtimeSwitch()).toBe(CLAUDE_RUNTIME_SWITCH);
    expect(harness.runtimeSwitch()).toBe(build().harness.runtimeSwitch());
  });

  test('U5 a newest record larger than the tail window reads as a turn at work, with no wider read', async () => {
    const { harness, writeHome } = build();
    await harness.start(spec(), runner({}), { names: [] } as never);
    const done = JSON.stringify({
      type: 'assistant',
      uuid: 'a0',
      timestamp: T,
      message: { id: 'm0', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' },
    });
    const bigResult = (bytes: number) =>
      JSON.stringify({
        type: 'user',
        uuid: 'u9',
        timestamp: T,
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(bytes) }] },
      });

    // 600 KB: past the 512 KB window. The window is never widened (one wider parse is a >5 ms slice on the main thread),
    // so the older end-of-turn record behind it is NOT seen: the turn is at work, never "no transcript".
    await writeHome('projects/-work/conv-1.jsonl', `${done}\n${bigResult(600 * 1024)}\n`);
    const cut = await harness.transcriptTail(FERRET, 10);
    expect(cut).toEqual({ kind: 'read', records: [{ kind: 'work' }] });

    // 5 MB: the same answer.
    await writeHome('projects/-work/conv-1.jsonl', `${done}\n${bigResult(5 * 1024 * 1024)}\n`);
    expect(await harness.transcriptTail(FERRET, 10)).toEqual({ kind: 'read', records: [{ kind: 'work' }] });
  });

  test('BG-041 a cut record followed by a bookkeeping line or an unfinished one still reads as a turn at work', async () => {
    const { harness, writeHome } = build();
    await harness.start(spec(), runner({}), { names: [] } as never);
    const bigResult = JSON.stringify({
      type: 'user',
      uuid: 'u9',
      timestamp: T,
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(600 * 1024) }] },
    });
    const bookkeeping = JSON.stringify({ type: 'system', subtype: 'turn_duration', uuid: 's1', timestamp: T });
    const finished = JSON.stringify({
      type: 'assistant',
      uuid: 'a1',
      timestamp: T,
      message: { id: 'm1', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' },
    });

    // A system line after the cut record: nothing in the window says where the turn stands.
    await writeHome('projects/-work/conv-1.jsonl', `${bigResult}\n${bookkeeping}\n`);
    expect(await harness.transcriptTail(FERRET, 10)).toEqual({ kind: 'read', records: [{ kind: 'work' }] });

    // A bookkeeping line the tail DOES read (a compaction boundary) is kept, and the turn is still at work.
    const compacted = JSON.stringify({
      type: 'system',
      subtype: 'compact_boundary',
      timestamp: T,
      compactMetadata: { trigger: 'auto', preTokens: 100, postTokens: 10 },
    });
    await writeHome('projects/-work/conv-1.jsonl', `${bigResult}\n${compacted}\n`);
    const kept = await harness.transcriptTail(FERRET, 10);
    expect(kept.kind === 'read' && kept.records.map(record => record.kind)).toEqual(['compaction', 'work']);

    // An unfinished line (being written right now) after it: the same.
    await writeHome('projects/-work/conv-1.jsonl', `${bigResult}\n${bookkeeping}\n{"type":"assistant","uu`);
    expect(await harness.transcriptTail(FERRET, 10)).toEqual({ kind: 'read', records: [{ kind: 'work' }] });

    // A whole message after the cut record decides the turn itself: no mark is added.
    await writeHome('projects/-work/conv-1.jsonl', `${bigResult}\n${bookkeeping}\n${finished}\n`);
    const decided = await harness.transcriptTail(FERRET, 10);
    expect(decided.kind === 'read' && decided.records.some(record => record.kind === 'turn')).toBe(true);
    expect(decided.kind === 'read' && decided.records.every(record => record.kind !== 'work')).toBe(true);
  });

  describe('G162 transcriptBytes: a windowed, unmasked byte handle over the proved transcript', () => {
    const TRANSCRIPT = 'projects/-work/conv-1.jsonl';
    const line = (n: number) =>
      `${JSON.stringify({ type: 'user', uuid: `u${n}`, timestamp: T, message: { content: `m${n}` } })}\n`;
    const open = async (text = `${line(1)}${line(2)}`) => {
      const built = build();
      await built.harness.start(spec(), runner({}), { names: [] } as never);
      await built.writeHome(TRANSCRIPT, text);
      const handle = await built.harness.transcriptBytes(FERRET);
      if (handle === undefined) throw new Error('the transcript is proved');
      return { ...built, handle, text };
    };
    const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

    test('a ferret with no binding, or a binding that is not a conversation id in an absolute folder, has no bytes', async () => {
      const { harness, writeHome } = build();
      expect(await harness.transcriptBytes(FERRET)).toBeUndefined();
      await writeHome('conversation.json', JSON.stringify({ format: 1, id: '../../etc/passwd', cwd: '/work' }));
      expect(await harness.transcriptBytes(FERRET)).toBeUndefined();
      await writeHome('conversation.json', JSON.stringify({ format: 1, id: 'conv-1', cwd: 'relative' }));
      expect(await harness.transcriptBytes(FERRET)).toBeUndefined();
      // A binding that proves a file that is not there proves nothing.
      await writeHome('conversation.json', JSON.stringify({ format: 1, id: 'conv-1', cwd: '/work' }));
      expect(await harness.transcriptBytes(FERRET)).toBeUndefined();
    });

    test('the handle reads the assigned conversation UNMASKED, with a stable token and the file’s size', async () => {
      const { harness, handle } = await open(`${line(1)}SECRET\n`);
      expect(handle.format).toBe('claude');
      expect(handle.size).toBe(`${line(1)}SECRET\n`.length);
      expect(handle.mtimeMs).toBeGreaterThan(0);
      expect(text(await handle.read(0, handle.size))).toContain('SECRET');
      expect((await harness.transcriptBytes(FERRET))?.file).toBe(handle.file);
      expect(handle.file).toMatch(/^[0-9a-f]{22}$/);
    });

    test('the token changes when the file is replaced', async () => {
      const { harness, handle, writeHome } = await open();
      await writeHome(TRANSCRIPT, line(9));
      const again = await harness.transcriptBytes(FERRET);
      expect(again?.file).not.toBe(handle.file);
    });

    test('a read past the end is short, and one wholly past it is empty', async () => {
      const { handle, text: whole } = await open();
      expect(text(await handle.read(whole.length - 5, 100))).toBe(whole.slice(-5));
      expect((await handle.read(whole.length + 10, 100)).length).toBe(0);
      expect((await handle.read(0, 0)).length).toBe(0);
    });

    test('a read is clamped to the 4 MiB window', async () => {
      const { handle } = await open('x'.repeat(5 * 1024 * 1024));
      expect((await handle.read(0, 5 * 1024 * 1024)).length).toBe(4 * 1024 * 1024);
      expect((await handle.read(4 * 1024 * 1024, 5 * 1024 * 1024)).length).toBe(1024 * 1024);
    });

    test('a negative, fractional or huge offset or length is refused, naming no path', async () => {
      const { handle } = await open();
      for (const [offset, length] of [
        [-1, 10],
        [0, -1],
        [1.5, 10],
        [0, 2.5],
        [2 ** 60, 10],
        [0, 2 ** 60],
        [Number.NaN, 10],
        [Number.POSITIVE_INFINITY, 10],
      ] as const) {
        const failure = await handle.read(offset, length).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(RangeError);
        expect(String((failure as Error).message)).not.toContain(fixture);
      }
    });

    test('the handle and every error it raises carry no path', async () => {
      const { handle, writeHome } = await open();
      const shown = JSON.stringify(
        Object.fromEntries(Object.entries(handle).filter(([, v]) => typeof v !== 'function')),
      );
      for (const secret of [fixture, HOME, 'conv-1', 'projects', 'agent-homes']) expect(shown).not.toContain(secret);
      await writeHome(TRANSCRIPT, line(9));
      const replaced = await handle.read(0, 10).catch((error: unknown) => error);
      expect(replaced).toBeInstanceOf(HarnessTranscriptReplaced);
      const said = `${(replaced as Error).message} ${(replaced as Error).stack ?? ''}`;
      for (const secret of [fixture, HOME, 'conv-1.jsonl', 'agent-homes']) expect(said).not.toContain(secret);
    });

    test('a file replaced after the proof is refused: by a new file, by a symlink put in its place, and by removal', async () => {
      const { handle, writeHome } = await open();
      expect((await handle.stat())?.size).toBe(handle.size);
      // A new file at the same name (an atomic replace): another inode.
      await writeHome(TRANSCRIPT, line(9));
      await expect(handle.read(0, 10)).rejects.toBeInstanceOf(HarnessTranscriptReplaced);
      expect(await handle.stat()).toBeUndefined();

      // A symlink at the name, to a file outside the home that holds bytes of its own.
      const reopened = await open();
      const outside = join(fixture, 'outside.jsonl');
      await writeFile(outside, 'OUTSIDE-BYTES\n');
      const target = join(HOME, TRANSCRIPT);
      await rm(target);
      await symlink(outside, target);
      const failure = await reopened.handle.read(0, 100).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(HarnessTranscriptReplaced);
      expect(await reopened.handle.stat()).toBeUndefined();
      // Opening afresh over the link proves nothing either.
      expect(await reopened.harness.transcriptBytes(FERRET)).toBeUndefined();

      // Gone.
      await rm(target);
      const gone = await open();
      await rm(join(HOME, TRANSCRIPT));
      await expect(gone.handle.read(0, 10)).rejects.toBeInstanceOf(HarnessTranscriptReplaced);
      expect(await gone.handle.stat()).toBeUndefined();
    });
  });

  describe('G162: entries() reads the NEWEST 8 MiB of a long transcript, never its first', () => {
    const MIB = 1024 * 1024;
    const OLD_AT = '2026-11-10T00:00:00.000Z';
    const NEW_AT = '2026-11-11T00:00:00.000Z';
    const user = (uuid: string, at: string, text: string): string =>
      `${JSON.stringify({ type: 'user', uuid, timestamp: at, message: { content: text } })}\n`;
    const pad = (megabytes: number): string =>
      `${JSON.stringify({ type: 'system', subtype: 'x', uuid: 's', timestamp: OLD_AT, pad: 'p'.repeat(megabytes * MIB) })}\n`;

    test('a delivered input after 9 MiB is in the entries, and the cut-off oldest one is not', async () => {
      const { harness, writeHome } = build();
      await harness.start(spec(), runner({}), { names: [] } as never);
      await writeHome(
        'projects/-work/conv-1.jsonl',
        user('u1', OLD_AT, 'OLDEST') + pad(9) + user('u2', NEW_AT, 'NEWEST'),
      );
      const texts = (await harness.transcript.read(FERRET)).map(entry => entry.text);
      expect(texts).toContain('NEWEST');
      expect(texts).not.toContain('OLDEST');
    });

    test('the first line of a cut window is the end of a record and is dropped; a record that begins ON the window start is kept', async () => {
      const { harness, writeHome } = build();
      await harness.start(spec(), runner({}), { names: [] } as never);
      const last = user('u3', NEW_AT, 'THIRD');
      const first = user('u1', OLD_AT, 'OLDEST');
      const middleOf = (text: number): string => user('u2', NEW_AT, 'M'.repeat(text));
      // The middle record is sized so that it and the last one are EXACTLY the window (8 MiB): the window starts on its
      // first byte, the byte before it ends a record, and it is kept.
      const fit = 8 * MIB - Buffer.byteLength(last) - Buffer.byteLength(middleOf(0));
      await writeHome('projects/-work/conv-1.jsonl', first + middleOf(fit) + last);
      expect((await harness.transcript.read(FERRET)).map(entry => entry.id)).toEqual(['u2', 'u3']);
      // One byte more and the window starts INSIDE the middle record: that half record is dropped, never parsed.
      await writeHome('projects/-work/conv-1.jsonl', first + middleOf(fit + 1) + last);
      expect((await harness.transcript.read(FERRET)).map(entry => entry.id)).toEqual(['u3']);
    });

    test('a window that does not reach back to the asked instant is NOT covered; a whole small file always is', async () => {
      const { harness, writeHome } = build();
      await harness.start(spec(), runner({}), { names: [] } as never);
      await writeHome(
        'projects/-work/conv-1.jsonl',
        user('u1', OLD_AT, 'OLDEST') + pad(9) + user('u2', NEW_AT, 'NEWEST'),
      );
      const cut = await harness.transcript.readCovering!(FERRET, OLD_AT as Instant);
      expect(cut.entries.map(entry => entry.text)).toEqual(['NEWEST']);
      // The oldest complete record read is NEWER than the instant the caller needs: what lies before it is unknown.
      expect(cut.covered).toBe(false);
      // The window's oldest record is not newer than an instant after it: the read covers that.
      expect((await harness.transcript.readCovering!(FERRET, '2026-11-12T00:00:00.000Z' as Instant)).covered).toBe(
        true,
      );
      // A file under the window is read whole, so it covers everything, with the ordinals and ids it always had.
      await writeHome('projects/-work/conv-1.jsonl', user('u1', OLD_AT, 'ONLY'));
      const whole = await harness.transcript.readCovering!(FERRET, '2020-01-01T00:00:00.000Z' as Instant);
      expect(whole.covered).toBe(true);
      expect(whole.entries.map(entry => entry.id)).toEqual(['u1']);
    });

    test('a cut window whose only record is partial reads no entry and is not covered', async () => {
      const { harness, writeHome } = build();
      await harness.start(spec(), runner({}), { names: [] } as never);
      await writeHome('projects/-work/conv-1.jsonl', pad(9));
      const cut = await harness.transcript.readCovering!(FERRET, NEW_AT as Instant);
      expect(cut.entries).toEqual([]);
      expect(cut.covered).toBe(false);
    });

    describe('another conversation of this ferret that began after an instant (the guard against typing a delivered message again)', () => {
      const LONG_AGO = '2020-01-01T00:00:00.000Z' as Instant;
      const NEVER = '2999-01-01T00:00:00.000Z' as Instant;

      test('names a conversation in the ferret’s own project folder written since the instant, never the bound one', async () => {
        const { harness, writeHome } = build();
        await harness.start(spec(), runner({}), { names: [] } as never);
        await writeHome('projects/-work/conv-1.jsonl', user('u1', OLD_AT, 'BOUND'));
        await writeHome('projects/-work/conv-2.jsonl', user('u2', NEW_AT, 'AFTER A CLEAR'));
        await writeHome('projects/-other/conv-3.jsonl', user('u3', NEW_AT, 'ANOTHER FOLDER'));
        expect(await harness.transcript.newerConversations!(FERRET, LONG_AGO)).toEqual(['conv-2']);
        expect(await harness.transcript.newerConversations!(FERRET, NEVER)).toEqual([]);
      });

      test('throws, never answers "nothing newer", when the look cannot be made (no home record, a torn one, no folder)', async () => {
        const { harness, writeHome } = build();
        // No home record yet.
        await expect(harness.transcript.newerConversations!(FERRET, LONG_AGO)).rejects.toThrow();
        await harness.start(spec(), runner({}), { names: [] } as never);
        // The conversation folder does not exist (nothing was ever written there).
        await expect(harness.transcript.newerConversations!(FERRET, LONG_AGO)).rejects.toThrow();
        await writeHome('projects/-work/conv-1.jsonl', user('u1', OLD_AT, 'BOUND'));
        expect(await harness.transcript.newerConversations!(FERRET, LONG_AGO)).toEqual([]);
        // The home record is torn.
        await writeHome('conversation.json', '{"format":1,"id":');
        await expect(harness.transcript.newerConversations!(FERRET, LONG_AGO)).rejects.toThrow();
        // An instant that is not a time cannot be looked from.
        await expect(harness.transcript.newerConversations!(FERRET, 'soon' as Instant)).rejects.toThrow();
      });

      test('does not count a conversation another ferret of this machine holds, and counts one nobody is known to hold', async () => {
        const { harness, roots, writeHome } = build();
        await harness.start(spec(), runner({}), { names: [] } as never);
        await writeHome('projects/-work/conv-1.jsonl', user('u1', OLD_AT, 'BOUND'));
        await writeHome('projects/-work/conv-4.jsonl', user('u4', NEW_AT, 'THE OTHER FERRET’S'));
        await writeHome('projects/-work/conv-5.jsonl', user('u5', NEW_AT, 'NOBODY KNOWN'));
        const other = roots.root('agent-homes', { subfolder: 'f2' });
        const binding = other.resolve('conversation.json');
        if (!binding.ok) throw new Error('invalid test fixture path');
        await other.writeText(binding.value, homeConversationRecord('conv-4', '/work'));
        expect(await harness.transcript.newerConversations!(FERRET, LONG_AGO)).toEqual(['conv-5']);
      });
    });

    describe('a record without a uuid keeps ONE identity whichever window reads it (rv2 P1)', () => {
      const queueOp = (): string =>
        `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: NEW_AT, content: 'HELD PROMPT' })}\n`;
      const drain = (text: string): string =>
        `${JSON.stringify({
          type: 'attachment',
          timestamp: NEW_AT,
          attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: text },
        })}\n`;
      const idsOf = async (harness: ReturnType<typeof build>['harness']): Promise<Record<string, string>> =>
        Object.fromEntries((await harness.transcript.read(FERRET)).map(entry => [entry.text ?? entry.id, entry.id]));

      test('a drain and a queue record keep their ids when an append first pushes the file past 8 MiB', async () => {
        const { harness, writeHome } = build();
        await harness.start(spec(), runner({}), { names: [] } as never);
        const path = 'projects/-work/conv-1.jsonl';
        // 7 MiB in front of the records (a whole read), then 2 MiB more after them (a cut read that still holds them).
        const head = pad(7) + queueOp() + drain('DRAINED PROMPT');
        await writeHome(path, head);
        const whole = await idsOf(harness);
        expect(Object.keys(whole).sort()).toEqual(['DRAINED PROMPT', 'HELD PROMPT']);
        await writeHome(path, head + pad(2));
        const cut = await idsOf(harness);
        expect(cut).toEqual(whole);
      });

      test('the ids do not depend on where the window starts: two cut windows of one growing file agree', async () => {
        const { harness, writeHome } = build();
        await harness.start(spec(), runner({}), { names: [] } as never);
        const path = 'projects/-work/conv-1.jsonl';
        const head = pad(5) + drain('DRAINED PROMPT') + pad(2) + queueOp();
        await writeHome(path, head + pad(2));
        const first = await idsOf(harness);
        // Growth moves the window start; the records are still inside it.
        await writeHome(path, head + pad(2) + user('u9', NEW_AT, 'later'));
        const second = await idsOf(harness);
        expect(second['DRAINED PROMPT']).toBe(first['DRAINED PROMPT']);
        expect(second['HELD PROMPT']).toBe(first['HELD PROMPT']);
      });

      test('a drain without a uuid is named `queued-prompt:<byte offset of its line>`, the key the v4 converter rewrites a claim to', async () => {
        const { harness, writeHome } = build();
        await harness.start(spec(), runner({}), { names: [] } as never);
        const prefix = `${JSON.stringify({ type: 'system', pad: 'p'.repeat(200) })}\n`;
        await writeHome('projects/-work/conv-1.jsonl', prefix + drain('ONE DRAIN'));
        const entry = (await harness.transcript.read(FERRET)).find(each => each.text === 'ONE DRAIN');
        // the one-time home conversion turns v4's `<path>#<start>#<end>` into this exact spelling.
        expect(entry?.id).toBe(`queued-prompt:${Buffer.byteLength(prefix)}`);
      });

      test('two identical drains stay two records', async () => {
        const { harness, writeHome } = build();
        await harness.start(spec(), runner({}), { names: [] } as never);
        await writeHome('projects/-work/conv-1.jsonl', drain('SAME') + drain('SAME'));
        const ids = (await harness.transcript.read(FERRET)).map(entry => entry.id);
        expect(new Set(ids).size).toBe(2);
      });

      test('one delivered input confirms at most ONE send, across the 8 MiB transition (positive control)', async () => {
        const { harness, writeHome } = build();
        await harness.start(spec(), runner({}), { names: [] } as never);
        const path = 'projects/-work/conv-1.jsonl';
        const message = 'repeat this exact queued message';
        const head = pad(7) + drain(message);
        await writeHome(path, head);
        // The Conversation side, over the real harness's own reader: the delivery matcher claims a record by its entry id.
        const reader = (): Promise<readonly TranscriptEntry[]> => harness.transcript.read(FERRET);
        const claimed = new Set<string>();
        const claim = async (): Promise<boolean> => {
          const found = (await reader()).find(entry => entry.text === message && !claimed.has(entry.id));
          if (found === undefined) return false;
          claimed.add(found.id);
          return true;
        };
        expect(await claim()).toBe(true);
        // Control: below the limit the same record cannot confirm a second send.
        expect(await claim()).toBe(false);
        await writeHome(path, head + pad(2));
        // Across the limit it still cannot: it is the same record under the same key.
        expect(await claim()).toBe(false);
      });
    });
  });

  test('dialogs.current finds nothing on an empty pane and answer refuses a prompt that is gone', async () => {
    const { harness, panes } = build();
    panes.remember(FERRET, '%7');

    expect(await harness.dialogs.current(FERRET)).toBeUndefined();
    expect(await harness.dialogs.answer(FERRET, '0123456789abcdef', '1')).toMatchObject({ status: 'refused' });
  });
});

const frameOf = async (name: string): Promise<string> =>
  await Bun.file(`${import.meta.dir}/../fixtures/${name}.txt`).text();

describe('ClaudeHarness: finding claude and updating it', () => {
  test('discover names the setting that points at a claude that is not there', async () => {
    const { harness } = build({
      location: {
        locate: async () => ({
          outcome: 'override-absent',
          path: '/opt/nowhere/claude',
          declaredBy: 'config/harness-claude-code.yaml binary',
          reason: 'nothing there starts when asked for its version',
        }),
      },
    });

    expect(await harness.discover()).toEqual({
      found: false,
      reason:
        'config/harness-claude-code.yaml binary names /opt/nowhere/claude, but nothing there starts when asked for its version',
    });
  });

  test('update says what an update refused, raises what it did not expect, and reports a job that finished', async () => {
    const report = (outcome: string, message: string, to?: string) => ({
      state: 'finished',
      report: { outcome, message, ...(to === undefined ? {} : { to }) },
    });
    const viewing = (job: unknown) => async () => ({ job });
    const updating = (overrides: Record<string, unknown>) => ({
      start: async () => ({}),
      settled: async () => undefined,
      view: viewing(null),
      ...overrides,
    });

    const refused = build({
      update: updating({
        start: async () => {
          throw new HarnessUpdateRefusal('harness_update_running' as never, 'an update is already running');
        },
      }),
    });
    const crashed = build({
      update: updating({
        start: async () => {
          throw new Error('the disk is gone');
        },
      }),
    });
    const unfinished = build({ update: updating({ view: viewing(null) }) });
    const succeeded = build({ update: updating({ view: viewing(report('succeeded', 'Updated claude.', '2.2.0')) }) });
    const failed = build({ update: updating({ view: viewing(report('failed', 'The update stopped.')) }) });

    expect(await refused.harness.update()).toEqual({ updated: false, sentence: 'an update is already running' });
    await expect(crashed.harness.update()).rejects.toThrow('the disk is gone');
    expect(await unfinished.harness.update()).toEqual({ updated: false, sentence: 'The update did not finish.' });
    expect(await succeeded.harness.update()).toEqual({ updated: true, version: '2.2.0', sentence: 'Updated claude.' });
    expect(await failed.harness.update()).toEqual({ updated: false, sentence: 'The update stopped.' });
  });
});

describe('ClaudeHarness: what the pane asks and how it is answered', () => {
  const answering = () => {
    const sent: { to: string; body: unknown }[] = [];
    const service = (to: string, cleared: boolean) => ({
      answer: async (_ferret: string, body: unknown) => {
        sent.push({ to, body });
        return { cleared };
      },
    });
    return { sent, service };
  };

  test('current names a permission prompt and a harness dialog, with the choices each offers', async () => {
    const permission = build({ frame: await frameOf('permission-prompts/claude-2.1.220-bash') });
    const dialog = build({ frame: await frameOf('harness-dialogs/claude-2.1.281-settings-error') });
    permission.panes.remember(FERRET, '%7');
    dialog.panes.remember(FERRET, '%7');

    const asked = await permission.harness.dialogs.current(FERRET);
    const raised = await dialog.harness.dialogs.current(FERRET);

    expect(asked).toMatchObject({ kind: 'permission' });
    expect(asked?.choices.length).toBeGreaterThan(1);
    expect(raised).toMatchObject({ kind: 'harness' });
    expect(raised?.choices.length).toBeGreaterThan(0);
  });

  test('answer sends a permission choice, a denial or an escape through the permission service, and queues what is not cleared', async () => {
    const { sent, service } = answering();
    const { harness, panes } = build({
      frame: await frameOf('permission-prompts/claude-2.1.220-bash'),
      permission: service('permission', true),
    });
    const queued = answering();
    const queuing = build({
      frame: await frameOf('permission-prompts/claude-2.1.220-bash'),
      permission: queued.service('permission', false),
    });
    panes.remember(FERRET, '%7');
    queuing.panes.remember(FERRET, '%7');
    const id = (await harness.dialogs.current(FERRET))?.id as string;

    expect(await harness.dialogs.answer(FERRET, id, '2')).toEqual({ status: 'delivered', id });
    expect(await harness.dialogs.answer(FERRET, id, 'deny')).toEqual({ status: 'delivered', id });
    expect(await harness.dialogs.answer(FERRET, id, 'escape')).toEqual({ status: 'delivered', id });
    expect(await queuing.harness.dialogs.answer(FERRET, id, '1')).toEqual({ status: 'queued', id });
    expect(sent.map(item => item.body)).toEqual([
      { kind: 'choice', number: 2, requestId: id },
      { kind: 'deny', requestId: id },
      { kind: 'deny', requestId: id },
    ]);
  });

  test('answer sends a harness dialog’s choice or escape through the dialog service, and refuses what is not a choice', async () => {
    const { sent, service } = answering();
    const { harness, panes } = build({
      frame: await frameOf('harness-dialogs/claude-2.1.281-settings-error'),
      dialog: service('dialog', true),
    });
    panes.remember(FERRET, '%7');
    const id = (await harness.dialogs.current(FERRET))?.id as string;

    expect(await harness.dialogs.answer(FERRET, id, '1')).toEqual({ status: 'delivered', id });
    expect(await harness.dialogs.answer(FERRET, id, 'escape')).toEqual({ status: 'delivered', id });
    expect(await harness.dialogs.answer(FERRET, id, 'maybe')).toEqual({
      status: 'refused',
      id,
      reason: 'maybe is not a choice',
    });
    expect(sent.map(item => item.body)).toEqual([
      { kind: 'choice', number: 1, dialogId: id },
      { kind: 'escape', dialogId: id },
    ]);
  });

  test('answer refuses with the service’s own sentence when it cannot send, and says nothing of a pane it cannot read', async () => {
    const failing = {
      answer: async () => {
        throw new Error('the pane could not be typed into');
      },
    };
    const refused = build({ frame: await frameOf('permission-prompts/claude-2.1.220-bash'), permission: failing });
    const noTmux = build({ spawnThrows: true });
    const unreadable = build({ tmux: () => 1 });
    refused.panes.remember(FERRET, '%7');
    noTmux.panes.remember(FERRET, '%7');
    unreadable.panes.remember(FERRET, '%7');
    const id = (await refused.harness.dialogs.current(FERRET))?.id as string;

    expect(await refused.harness.dialogs.answer(FERRET, id, '1')).toEqual({
      status: 'refused',
      id,
      reason: 'the pane could not be typed into',
    });
    expect(await noTmux.harness.dialogs.current(FERRET)).toBeUndefined();
    expect(await unreadable.harness.dialogs.current(FERRET)).toBeUndefined();
    // A ferret whose pane this daemon has never seen has no prompt to read.
    expect(await build().harness.dialogs.current('f9' as FerretId)).toBeUndefined();
  });

  test('deliver says tmux is missing when it cannot be started', async () => {
    const { harness } = build({ spawnThrows: true });

    const outcome = await harness.deliver(FERRET, '%7' as never, { id: 'm1', text: 'hello' } as never);

    expect(outcome).toEqual({ status: 'refused', id: 'm1', reason: 'tmux is not installed' });
  });
});

describe('ClaudeHarness: the history folder and the transcript follower', () => {
  test('lists a conversation whose first record is cut off, and none whose records name no folder', async () => {
    const { harness } = build();
    await mkdir(join(HISTORY, 'projects/p'), { recursive: true });
    await Bun.write(join(HISTORY, 'projects/p/c-1.jsonl'), `{"cut off\n${JSON.stringify({ cwd: '/work' })}\n`);
    await Bun.write(join(HISTORY, 'projects/p/c-2.jsonl'), `${JSON.stringify({ type: 'summary' })}\n`);

    expect((await harness.conversations.list(undefined)).map(item => [item.id, item.folder])).toEqual([
      ['c-1', '/work'],
    ]);
  });

  test('follow yields each record once, however often the transcript is read again, and stops when told to', async () => {
    const { harness, writeHome } = build();
    await harness.start(spec(), runner({}), { names: [] } as never);
    const record = (id: string) =>
      JSON.stringify({ type: 'assistant', uuid: id, timestamp: T, message: { content: [] } });
    await writeHome('projects/-work/conv-1.jsonl', `${record('one')}\n`);
    const controller = new AbortController();
    const seen: string[] = [];

    for await (const entry of harness.transcript.follow(FERRET, controller.signal)) {
      seen.push(entry.id);
      if (seen.length === 1) await writeHome('projects/-work/conv-1.jsonl', `${record('one')}\n${record('two')}\n`);
      if (seen.length === 2) controller.abort();
    }

    expect(seen).toEqual(['one', 'two']);
  });
});

harnessConformance('Claude Code (real kernel roots)', () => {
  const { harness, tmux } = build();
  return {
    harness,
    runner: new FakeRunner(),
    spec: spec(),
    // Each delivery that reaches the ferret types its text into the pane once (`send-keys -l`).
    deliveredCount: () => tmux.filter(args => args[0] === 'send-keys' && args.includes('-l')).length,
  };
});

// ─── W2-c: what a launch ran under (Harness.launchSettings; today's FileLaunchSettingsDigest, F-0422) ──────────────

/**
 * The REAL kernel state port (the subsystem damage policy is the kernel's, not `MemoryStateFolder`'s) over an
 * in-memory disk, holding one healthy record (`f2`) and one record of the named kind of bad (`f1`).
 */
const damagedShapes = {
  'wrong schema': '{"format":1,"sections":{}}\n',
  'not JSON': 'not json at all',
  'a link (the disk refuses to read it)': undefined,
} as const;

async function realPortWithBadRecord(shape: keyof typeof damagedShapes, healthy: string) {
  const memory = kernelState.createMemoryHostFs();
  const base = '/fy/state/claude-code/launch-settings';
  const link = `${base}/f1.json`;
  await memory.writeAtomic(`${base}/f2.json`, healthy, 0o600);
  await memory.writeAtomic(link, damagedShapes[shape] ?? '{}', 0o600);
  const fs = {
    ...memory,
    readText: async (path: string) => {
      if (shape.startsWith('a link') && path === link) throw new Error('ELOOP: a link is never followed');
      return await memory.readText(path);
    },
    readBytes: async (path: string) => {
      if (shape.startsWith('a link') && path === link) throw new Error('ELOOP: a link is never followed');
      return await memory.readBytes(path);
    },
  };
  const opening = await kernelState.openPluginState({
    home: '/fy',
    pluginId: 'claude-code',
    files: [CLAUDE_CODE_LAUNCH_SETTINGS],
    fs,
  });
  const changed: unknown[] = [];
  const port = kernelState.createStatePort({
    home: '/fy',
    pluginId: 'claude-code',
    files: [CLAUDE_CODE_LAUNCH_SETTINGS],
    fs,
    initialDamage: opening.damaged,
    initialNarrowed: opening.narrowed,
    changed: damage => changed.push(damage),
  });
  return { opening, port, changed, memory };
}

const HEALTHY_RECORD = `${JSON.stringify({ format: 1, sections: Object.fromEntries(['fixed-layer', 'hooks', 'permission-mode', 'settings'].map(name => [name, 'a'.repeat(64)])) })}\n`;

describe('F-0422 one bad launch-settings record is that ferret’s nothing-to-say, never the whole plugin’s damage', () => {
  for (const shape of Object.keys(damagedShapes) as (keyof typeof damagedShapes)[]) {
    test(`F-0422 ${shape}: the plugin stays healthy at boot and on a read, the answer is unknown, and another ferret is unaffected`, async () => {
      const { opening, port, changed } = await realPortWithBadRecord(shape, HEALTHY_RECORD);
      expect(CLAUDE_CODE_LAUNCH_SETTINGS.onDamaged).not.toBe('subsystem');
      // Boot: nothing the plugin answers `store_damaged` over.
      expect(opening.damaged).toEqual([]);

      const { harness } = build({ state: port });
      const bad = await harness.launchSettings(FERRET);
      const good = await harness.launchSettings('f2' as FerretId);

      expect(bad).toEqual({ kind: 'unknown' });
      // Runtime: the read did not flip the subsystem, and the host was never told of damage.
      expect(port.damaged()).toEqual([]);
      expect(changed).toEqual([]);
      // The neighbour's record still reads (it names settings this config does not have, so it is not unknown).
      expect(good.kind).not.toBe('unknown');
    });

    test(`F-0422 ${shape}: the ferret's next launch still starts and clears the bad record, with the plugin healthy throughout`, async () => {
      const { port, changed, memory } = await realPortWithBadRecord(shape, HEALTHY_RECORD);
      const { harness } = build({ state: port });

      const started = await harness.start(spec(), runner({}), { names: [] } as never);

      expect(started.ok).toBe(true);
      expect(port.damaged()).toEqual([]);
      expect(changed).toEqual([]);
      // BG-045: the bad record is removed AND this launch is recorded afresh (not left empty until the next launch).
      const rewritten = await memory.readText('/fy/state/claude-code/launch-settings/f1.json');
      expect(JSON.parse(rewritten ?? 'null')).toMatchObject({ format: 1 });
      expect(rewritten).not.toBe(damagedShapes[shape]);
    });
  }

  test('BG-045 F-0422 a REAL symlink at the record: a read is unknown, the launch removes the link and never follows it, and records afresh so the answer is current at once', async () => {
    // Arrange: a real tmp dir, the record a symlink to a file outside the plugin's state holding a fake secret.
    const home = join(fixture, 'link-home');
    const base = join(home, 'state/claude-code/launch-settings');
    await mkdir(base, { recursive: true, mode: 0o700 });
    const target = join(fixture, 'outside-target.json');
    await writeFile(target, 'FAKE-SECRET-FIXTURE');
    await symlink(target, join(base, 'f1.json'));
    const fs = kernelState.createNodeHostFs();
    const options = {
      home,
      pluginId: 'claude-code',
      files: [CLAUDE_CODE_LAUNCH_SETTINGS],
      fs,
      clock: { now: () => 0 as never },
    };
    const opening = await kernelState.openPluginState(options);
    const changed: unknown[] = [];
    const port = kernelState.createStatePort({
      ...options,
      initialDamage: opening.damaged,
      initialNarrowed: opening.narrowed,
      changed: damage => changed.push(damage),
    });
    const { harness } = build({ state: port });

    // Act
    const before = await harness.launchSettings(FERRET);
    const started = await harness.start(spec(), runner({}), { names: [] } as never);
    const after = await harness.launchSettings(FERRET);

    // Assert
    expect(before).toEqual({ kind: 'unknown' });
    expect(started.ok).toBe(true);
    expect((await lstat(join(base, 'f1.json'))).isSymbolicLink()).toBe(false);
    expect(await readFile(target, 'utf8')).toBe('FAKE-SECRET-FIXTURE');
    expect(after.kind).not.toBe('unknown');
    expect(port.damaged()).toEqual([]);
    expect(changed).toEqual([]);
  });
});

describe('F-0422 Claude Code records what a launch ran under and compares it with its settings now', () => {
  /** A setting value and a path: neither may be kept in the record or leave in an answer. */
  const SECRET = 'sk-live-W2C-claude-0123456789';
  type Config = { permissionMode: 'auto' | 'skip'; settings: Map<string, unknown>; hooks: Map<string, unknown> };
  const configured = (): Config => ({
    permissionMode: 'auto',
    settings: new Map([['base', { settings: { env: { API_TOKEN: SECRET }, model: 'opus' } }]]),
    hooks: new Map([['audit', { hooks: { PostToolUse: [{ command: `echo ${SECRET}` }] } }]]),
  });
  const over = (config: Config, state: StatePort) =>
    build({
      state,
      config: {
        file: () => ({ searchPaths: [], permissionMode: config.permissionMode }),
        collection: definition =>
          definition === CLAUDE_CODE_SETTINGS
            ? config.settings
            : definition === CLAUDE_CODE_HOOKS
              ? config.hooks
              : new Map(),
      },
    });
  const launchOf = async (config: Config, folder = new MemoryStateFolder()) => {
    const state = folder.port([CLAUDE_CODE_LAUNCH_SETTINGS]);
    const built = over(config, state);
    expect((await built.harness.start(spec(), runner({}), { names: [] } as never)).ok).toBe(true);
    return { ...built, folder, state };
  };

  test('F-0422 a start records one fingerprint per section in state/claude-code/launch-settings/<ferret>.json, values-free', async () => {
    const { folder } = await launchOf(configured());

    const raw = folder.raw(CLAUDE_CODE_LAUNCH_SETTINGS, FERRET) ?? '';
    const record = JSON.parse(raw) as { format: number; sections: Record<string, string> };

    expect(record.format).toBe(1);
    expect(Object.keys(record.sections).toSorted()).toEqual(['fixed-layer', 'hooks', 'permission-mode', 'settings']);
    for (const digest of Object.values(record.sections)) expect(digest).toMatch(/^[0-9a-f]{64}$/u);
    for (const value of [SECRET, '/work', 'auto', 'opus', 'API_TOKEN', HOME]) expect(raw).not.toContain(value);
  });

  test('F-0422 a launch reads the configuration once, so the home, the argv and the record cannot describe different settings', async () => {
    const config = configured();
    const reads = { file: 0, settings: 0, hooks: 0 };
    const state = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]);
    const { harness } = build({
      state,
      config: {
        file: () => (reads.file++, { searchPaths: [], permissionMode: config.permissionMode }),
        collection: definition => {
          if (definition === CLAUDE_CODE_SETTINGS) return reads.settings++, config.settings;
          if (definition === CLAUDE_CODE_HOOKS) return reads.hooks++, config.hooks;
          return new Map();
        },
      },
    });

    expect((await harness.start(spec(), runner({}), { names: [] } as never)).ok).toBe(true);
    expect(reads).toEqual({ file: 1, settings: 1, hooks: 1 });
    expect((await harness.resume(spec(), runner({}), { names: [] } as never, 'a-conversation-1')).ok).toBe(true);
    expect(reads).toEqual({ file: 2, settings: 2, hooks: 2 });
  });

  test('F-0422 nothing changed since the launch is current; the effort a launch asked for is not a setting', async () => {
    const config = configured();
    const folder = new MemoryStateFolder();
    const state = folder.port([CLAUDE_CODE_LAUNCH_SETTINGS]);
    const { harness } = over(config, state);
    await harness.start(spec({ effort: 'high' }), runner({}), { names: [] } as never);

    expect(await harness.launchSettings(FERRET)).toEqual({ kind: 'current' });
  });

  describe('^A525 the default permission mode is bypass: a harness file that says nothing skips every prompt', () => {
    const modeOf = (command: readonly string[] | undefined): string | undefined =>
      command?.[(command?.indexOf('--permission-mode') ?? -1) + 1];
    const launchedWith = async (file: () => unknown, call: 'start' | 'resume' = 'start') => {
      const state = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]);
      const { harness } = build({ state, config: { file, collection: () => new Map() } });
      const started: { command?: readonly string[] } = {};
      const result =
        call === 'start'
          ? await harness.start(spec(), runner(started), { names: [] } as never)
          : await harness.resume(spec(), runner(started), { names: [] } as never, 'a-conversation-1');
      expect(result.ok).toBe(true);
      return { harness, command: started.command };
    };

    test('no harness file at all launches with --permission-mode bypassPermissions, on a start and on a resume', async () => {
      expect(modeOf((await launchedWith(() => undefined)).command)).toBe('bypassPermissions');
      expect(modeOf((await launchedWith(() => undefined, 'resume')).command)).toBe('bypassPermissions');
    });

    test('a parsed file with no permissionMode launches bypass; an explicit auto launches auto', async () => {
      expect(modeOf((await launchedWith(() => HarnessConfigSchema.parse({}))).command)).toBe('bypassPermissions');
      expect(modeOf((await launchedWith(() => HarnessConfigSchema.parse({ permissionMode: 'auto' }))).command)).toBe(
        'auto',
      );
    });

    test('the launch record is made under the default, so a ferret launched with no file is current, and explicit skip is the same fingerprint', async () => {
      const bare = await launchedWith(() => undefined);
      expect(await bare.harness.launchSettings(FERRET)).toEqual({ kind: 'current' });
      const explicit = await launchedWith(() => ({ searchPaths: [], permissionMode: 'skip' }));
      expect(await explicit.harness.launchSettings(FERRET)).toEqual({ kind: 'current' });
      // The record the bare launch wrote answers current against an explicit auto only if the mode were still the old default.
      const drifting = { mode: undefined as 'auto' | undefined };
      const state = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]);
      const { harness } = build({
        state,
        config: {
          file: () => (drifting.mode === undefined ? undefined : { searchPaths: [], permissionMode: drifting.mode }),
          collection: () => new Map(),
        },
      });
      await harness.start(spec(), runner({}), { names: [] } as never);
      drifting.mode = 'auto';
      expect(await harness.launchSettings(FERRET)).toEqual({
        kind: 'drifted',
        sections: ['permission-mode', 'fixed-layer'],
      });
    });
  });

  describe('O11b: the prompt keys a real start asserts', () => {
    const WAIVER = 'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS=1';
    const config = (permissionMode: 'auto' | 'skip', dangerousRmWaiver: boolean) => ({
      file: () => ({ searchPaths: [], permissionMode, dangerousRmWaiver }),
      collection: () => new Map(),
    });
    const command = async (options: Parameters<typeof build>[0]): Promise<readonly string[]> => {
      const started: { command?: readonly string[] } = {};
      expect((await build(options).harness.start(spec(), runner(started), { names: [] } as never)).ok).toBe(true);
      return started.command ?? [];
    };

    test('the full rm waiver is set only by the setting on in bypass mode, and a start never sets it by default', async () => {
      expect(await command({})).not.toContain(WAIVER);
      expect(await command({ config: config('skip', false) })).not.toContain(WAIVER);
      expect(await command({ config: config('auto', true) })).not.toContain(WAIVER);
      expect(await command({ config: config('skip', true) })).toContain(WAIVER);
    });

    test('a start seeds the installed version as the last release notes seen, replacing an older one', async () => {
      const { harness } = build();
      await harness.prepareHome(spec());
      const older = JSON.parse(await readFile(join(HOME, '.claude.json'), 'utf8')) as Record<string, unknown>;
      await writeFile(join(HOME, '.claude.json'), JSON.stringify({ ...older, lastReleaseNotesSeen: '2.1.100' }));

      await harness.start(spec(), runner({}), { names: [] } as never);

      const now = JSON.parse(await readFile(join(HOME, '.claude.json'), 'utf8')) as Record<string, unknown>;
      expect(now.lastReleaseNotesSeen).toBe('2.1.220');
      expect(now.lspRecommendationDisabled).toBe(true);
      expect(now.claudeCodeHints).toEqual({ disabled: true });
    });

    test('turning the waiver on (effective in bypass mode) marks a running ferret outdated', async () => {
      const state = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]);
      let waiver = false;
      const live = {
        file: () => ({ searchPaths: [], permissionMode: 'skip', dangerousRmWaiver: waiver }),
        collection: () => new Map(),
      };
      const { harness } = build({ state, config: live });
      await harness.start(spec(), runner({}), { names: [] } as never);
      waiver = true;
      expect(await harness.launchSettings(FERRET)).toEqual({ kind: 'drifted', sections: ['fixed-layer'] });
    });

    test('turning the waiver off marks a ferret launched with it on outdated', async () => {
      const state = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]);
      let waiver = true;
      const live = {
        file: () => ({ searchPaths: [], permissionMode: 'skip', dangerousRmWaiver: waiver }),
        collection: () => new Map(),
      };
      const { harness } = build({ state, config: live });
      await harness.start(spec(), runner({}), { names: [] } as never);
      expect(await harness.launchSettings(FERRET)).toEqual({ kind: 'current' });
      waiver = false;
      expect(await harness.launchSettings(FERRET)).toEqual({ kind: 'drifted', sections: ['fixed-layer'] });
    });
  });

  describe('the question tool (^A527, again 2026-11-17: withheld from every ferret, with no setting to turn it back on)', () => {
    const NO_QUESTIONS = '--disallowed-tools=AskUserQuestion';
    // The old opt-in, as a file that still says it: nothing reads it any more, so it changes nothing.
    const staleOptIn = {
      file: () => ({ searchPaths: [], permissionMode: 'auto', questionTool: true }),
      collection: () => new Map(),
    };
    const launched = async (
      call: 'start' | 'resume',
      mode: 'interactive' | 'auto' | undefined,
      config?: typeof staleOptIn,
    ) => {
      const { harness } = build(config === undefined ? {} : { config });
      const started: { command?: readonly string[] } = {};
      const more = mode === undefined ? {} : { mode };
      const result =
        call === 'start'
          ? await harness.start(spec(more), runner(started), { names: [] } as never)
          : await harness.resume(spec(more), runner(started), { names: [] } as never, 'a-conversation-1');
      expect(result.ok).toBe(true);
      return started.command ?? [];
    };

    for (const call of ['start', 'resume'] as const) {
      test(`a ${call} withholds it exactly once from every ferret by default, an interactive one included`, async () => {
        for (const mode of ['interactive', 'auto', undefined] as const)
          expect((await launched(call, mode)).filter(argument => argument === NO_QUESTIONS)).toEqual([NO_QUESTIONS]);
      });

      test(`a ${call} still withholds it when the config file carries the old questionTool opt-in`, async () => {
        for (const mode of ['interactive', 'auto', undefined] as const)
          expect((await launched(call, mode, staleOptIn)).filter(argument => argument === NO_QUESTIONS)).toEqual([
            NO_QUESTIONS,
          ]);
      });
    }

    test('the mode never makes a launched ferret read as outdated: the recorded launch is current for either', async () => {
      for (const mode of ['interactive', 'auto'] as const) {
        const state = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]);
        const { harness } = build({ state });
        await harness.start(spec({ mode }), runner({}), { names: [] } as never);
        expect(await harness.launchSettings(FERRET)).toEqual({ kind: 'current' });
        await harness.resume(spec({ mode }), runner({}), { names: [] } as never, 'a-conversation-1');
        expect(await harness.launchSettings(FERRET)).toEqual({ kind: 'current' });
      }
    });
  });

  test('F-0422 each change since the launch names its section, and only its section', async () => {
    const config = configured();
    const { harness } = await launchOf(config);

    config.hooks = new Map([['audit', { hooks: { PostToolUse: [{ command: 'echo changed' }] } }]]);
    const hooks = await harness.launchSettings(FERRET);
    config.settings = new Map([['base', { settings: { model: 'sonnet' } }]]);
    const both = await harness.launchSettings(FERRET);
    config.settings = configured().settings;
    config.hooks = configured().hooks;
    config.permissionMode = 'skip';
    const mode = await harness.launchSettings(FERRET);

    expect(hooks).toEqual({ kind: 'drifted', sections: ['hooks'] });
    expect(both).toEqual({ kind: 'drifted', sections: ['settings', 'hooks'] });
    // The permission mode is in the fixed layer too, so a mode change moves both.
    expect(mode).toEqual({ kind: 'drifted', sections: ['permission-mode', 'fixed-layer'] });
  });

  test('F-0422 a resume records afresh, so a ferret relaunched on the new settings is current again', async () => {
    const config = configured();
    const { harness } = await launchOf(config);
    config.permissionMode = 'skip';
    expect((await harness.launchSettings(FERRET)).kind).toBe('drifted');

    await harness.resume(spec(), runner({}), { names: [] } as never, 'conv-1');

    expect(await harness.launchSettings(FERRET)).toEqual({ kind: 'current' });
  });

  test('F-0422 no record, a damaged one, one too large to be a record, or an id that is not a plain name is unknown', async () => {
    const folder = new MemoryStateFolder();
    const reads: string[] = [];
    const port = folder.port([CLAUDE_CODE_LAUNCH_SETTINGS]);
    const state: StatePort = {
      ...port,
      read: async (file, name) => (reads.push(name ?? ''), await port.read(file, name)),
      version: async (file, name) => (reads.push(`version:${name ?? ''}`), await port.version(file, name)),
    };
    const { harness } = over(configured(), state);
    const never = await harness.launchSettings(FERRET);
    folder.plant(CLAUDE_CODE_LAUNCH_SETTINGS, `{"format":1,"sections":{"settings":"${SECRET}"}}`, FERRET);
    const damaged = await harness.launchSettings(FERRET);
    folder.plant(CLAUDE_CODE_LAUNCH_SETTINGS, `{"format":1,"pad":"${'x'.repeat(8 * 1024)}"}`, FERRET);
    const readsBefore = reads.length;
    const oversized = await harness.launchSettings(FERRET);
    const crooked = await harness.launchSettings('../f2' as FerretId);

    for (const answer of [never, damaged, oversized, crooked]) expect(answer).toEqual({ kind: 'unknown' });
    expect(JSON.stringify(damaged)).not.toContain(SECRET);
    // Bounded: the oversized record is sized by one lstat and never read; a crooked id never reaches the state port.
    expect(reads.slice(readsBefore)).toEqual([`version:${FERRET}`]);
  });

  test('F-0422 a state port that faults while reading is unknown, and what it threw is dropped unread', async () => {
    const port = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]);
    const { harness } = over(configured(), {
      ...port,
      version: async () => {
        throw new Error(`EIO at ${HOME}: ${SECRET}`);
      },
    });

    const answer = await harness.launchSettings(FERRET);

    expect(answer).toEqual({ kind: 'unknown' });
    expect(JSON.stringify(answer)).not.toContain(SECRET);
  });

  test('F-0422 a record that cannot be written never fails the launch, and an older launch’s record is not left to answer', async () => {
    const config = configured();
    const { harness, folder } = await launchOf(config);
    config.permissionMode = 'skip';
    const port = folder.port([CLAUDE_CODE_LAUNCH_SETTINGS]);
    const failing = over(config, {
      ...port,
      write: async () => {
        throw new Error(`disk full at ${HOME} ${SECRET}`);
      },
    });

    const started = await failing.harness.start(spec(), runner({}), { names: [] } as never);

    expect(started.ok).toBe(true);
    expect(folder.raw(CLAUDE_CODE_LAUNCH_SETTINGS, FERRET)).toBeUndefined();
    expect(await harness.launchSettings(FERRET)).toEqual({ kind: 'unknown' });
  });

  test('F-0422 a record that can be neither written nor removed still never fails the launch', async () => {
    const config = configured();
    const { folder } = await launchOf(config);
    const port = folder.port([CLAUDE_CODE_LAUNCH_SETTINGS]);
    const failing = over(config, {
      ...port,
      write: async () => {
        throw new Error('disk full');
      },
      remove: async () => {
        throw new Error('disk gone');
      },
    });

    const started = await failing.harness.start(spec(), runner({}), { names: [] } as never);

    expect(started.ok).toBe(true);
  });
});

// ─── skills: Skills' shared folders linked into the ferret home (kernel batch #10, owner decision ^A466) ─────────────

describe('F-0006 prepareHome links the selected skills into the ferret home', () => {
  async function minted(name: string) {
    const installed = join(fixture, 'fy-home/state/skills/installed', name);
    await mkdir(installed, { recursive: true, mode: 0o700 });
    await writeFile(join(installed, 'SKILL.md'), `${name}\n`);
    const roots = rootsPortFor(
      nodeFs(() => crypto.randomUUID()),
      { home: join(fixture, 'fy-home'), plugin: 'skills', worktrees: join(fixture, 'worktrees') },
      [],
      () => undefined,
      {
        shareTrees: true,
        stateFiles: [defineState({ name: 'installed', path: 'installed/*', store: 'opaque', format: 1 })],
        onStop: () => {},
      },
    );
    return await roots.share({
      state: defineState({ name: 'installed', path: 'installed/*', store: 'opaque', format: 1 }),
      name,
    });
  }

  test('F-0006 a skill part with a shared folder is ONE link at skills/<name>, readable by the harness', async () => {
    const { harness } = build();
    const tree = await minted('review');
    await harness.prepareHome(spec({ parts: [{ kind: 'skill', name: 'review', tree }] }));
    const at = join(HOME, 'skills', 'review');
    expect((await lstat(at)).isSymbolicLink()).toBe(true);
    expect(await readFile(join(at, 'SKILL.md'), 'utf8')).toBe('review\n');
  });

  test('F-0006 a project skill part (no shared folder) is not copied or linked', async () => {
    const { harness } = build();
    await harness.prepareHome(spec({ parts: [{ kind: 'skill', name: 'local', path: '/work/.claude/skills/local' }] }));
    expect(
      await lstat(join(HOME, 'skills', 'local')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });

  test('F-0006 a stale folder in skills/ that no part names is swept', async () => {
    const { harness } = build();
    await mkdir(join(HOME, 'skills', 'stale'), { recursive: true });
    await harness.prepareHome(spec({ parts: [] }));
    expect(
      await lstat(join(HOME, 'skills', 'stale')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });
});

describe('a login’s provider values are not pinned in the home’s launch overlay (project .claude env wins)', () => {
  test('prepareHome writes no env into launch-settings.json for env parts, and no secret reference into any home file', async () => {
    const { harness } = build();

    const plan = await harness.prepareHome(
      spec({
        parts: [
          {
            kind: 'env',
            env: {
              ANTHROPIC_BASE_URL: 'https://gateway.example.test',
              ANTHROPIC_AUTH_TOKEN: '${secret:GW_TOKEN}',
              ANTHROPIC_API_KEY: '${secret?:OPTIONAL_KEY}',
              INDIRECT: '$GATEWAY_TOKEN',
            },
          },
        ],
      }),
    );

    const overlay = JSON.parse(await readFile(join(HOME, 'launch-settings.json'), 'utf8')) as { env?: unknown };
    expect(overlay.env).toBeUndefined();
    for (const file of plan.files) expect(await readFile(file, 'utf8')).not.toContain('secret');
  });

  test('a launch without a login writes an overlay with no env key', async () => {
    const { harness } = build();

    await harness.prepareHome(spec());

    const overlay = JSON.parse(await readFile(join(HOME, 'launch-settings.json'), 'utf8')) as { env?: unknown };
    expect(overlay.env).toBeUndefined();
  });
});

/**
 * Ferretry's message channel, at the launch argv of the harness `fy new` really uses (not the runtime wrapper): whether a
 * ferret gets the flag, the tools server and the instruction follows the `channels` setting, else the login's type.
 */
describe('the Claude channel in a real launch (ClaudeHarness.start)', () => {
  const CHANNEL_FLAG = '--dangerously-load-development-channels=server:ferretry';
  const account = (organizationType?: string) => ({
    kind: 'account',
    ...(organizationType === undefined ? {} : { organizationType }),
  });
  const launched = async (options: { channels?: boolean; parts?: unknown[]; method?: 'start' | 'resume' }) => {
    const { harness } = build({
      config: {
        file: () => ({
          searchPaths: [],
          permissionMode: 'auto',
          ...(options.channels === undefined ? {} : { channels: options.channels }),
        }),
        collection: () => new Map(),
      },
    });
    const started: { command?: readonly string[] } = {};
    const input = spec({ parts: options.parts ?? [account('claude_max')] });
    const result =
      options.method === 'resume'
        ? await harness.resume(input, runner(started), { names: [] } as never, 'conv-resume')
        : await harness.start(input, runner(started), { names: [] } as never);
    expect(result.ok).toBe(true);
    const memory = await readFile(join(HOME, 'CLAUDE.md'), 'utf8');
    const mcp = await readFile(join(HOME, 'mcp.json'), 'utf8').catch(() => undefined);
    return { argv: started.command ?? [], memory, mcp };
  };

  /** The servers the launch's MCP file holds, in file order. */
  const toolsServers = (mcp: string | undefined): unknown[] =>
    Object.values((JSON.parse(mcp ?? '{}') as { mcpServers: Record<string, unknown> }).mcpServers);

  for (const method of ['start', 'resume'] as const)
    test(`a claude_max login is launched (${method}) with the channel flag, the tools server on the MCP file and the instruction`, async () => {
      const { argv, memory, mcp } = await launched({ method });

      expect(argv).toContain(CHANNEL_FLAG);
      expect(argv).toContain('--mcp-config');
      expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(join(HOME, 'mcp.json'));
      const server = (JSON.parse(mcp ?? '{}') as { mcpServers: Record<string, unknown> }).mcpServers.ferretry;
      expect(server).toEqual({
        type: 'stdio',
        command: 'fy',
        args: ['mcp', 'serve'],
        env: { FY_TOKEN: '', [CHANNEL_LAUNCH_ENV]: '1' },
      });
      expect(memory).toContain('<channel source="ferretry">');
      expect(memory).toContain('act on them as work messages');
    });

  test('the argv puts the channel flag once, before the model, and the marker only beside it', async () => {
    const { argv, mcp } = await launched({});

    expect(argv.filter(word => word === CHANNEL_FLAG)).toHaveLength(1);
    expect(argv.indexOf(CHANNEL_FLAG)).toBeLessThan(argv.indexOf('--session-id'));
    expect(mcp).toContain('FERRETRY_CHANNEL');
  });

  test('an Enterprise or Team login, an unnamed type and no account at all are launched with no channel and no instruction', async () => {
    for (const parts of [[account('claude_enterprise')], [account('claude_team')], [account()], []] as unknown[][]) {
      const { argv, memory, mcp } = await launched({ parts });

      expect(argv.some(word => word.includes('development-channels'))).toBe(false);
      // The tools server is there with no channel: the MCP file is named, and carries no channel marker.
      expect(argv).toContain('--mcp-config');
      expect(toolsServers(mcp)).toEqual([
        { command: 'fy', args: ['mcp', 'serve'], env: { FY_TOKEN: '' }, type: 'stdio' },
      ]);
      expect(memory).not.toContain('<channel source="ferretry">');
    }
  });

  test('an explicit `channels: false` wins over a claude_max login', async () => {
    const { argv, memory, mcp } = await launched({ channels: false });

    expect(argv.some(word => word.includes('development-channels'))).toBe(false);
    expect(toolsServers(mcp)).toEqual([
      { command: 'fy', args: ['mcp', 'serve'], env: { FY_TOKEN: '' }, type: 'stdio' },
    ]);
    expect(memory).not.toContain('<channel source="ferretry">');
  });

  test('an explicit `channels: true` wins over an Enterprise login', async () => {
    const { argv, memory } = await launched({ channels: true, parts: [account('claude_enterprise')] });

    expect(argv).toContain(CHANNEL_FLAG);
    expect(memory).toContain('<channel source="ferretry">');
  });

  test('a profile’s own MCP server keeps its place, and a profile server named ferretry never replaces the channel’s', async () => {
    const { mcp } = await launched({
      parts: [
        account('claude_max'),
        { kind: 'mcp', name: 'docs', config: { command: 'docs-mcp' } },
        { kind: 'mcp', name: 'ferretry', config: { command: 'someone-else' } },
      ],
    });

    const servers = (JSON.parse(mcp ?? '{}') as { mcpServers: Record<string, { command: string }> }).mcpServers;
    expect(servers.docs?.command).toBe('docs-mcp');
    expect(servers.ferretry?.command).toBe('fy');
  });

  test('prepareHome writes the same MCP file and memory the launch will run on', async () => {
    const { harness } = build();
    await harness.prepareHome(spec({ parts: [account('claude_max')] }));

    expect(await readFile(join(HOME, 'mcp.json'), 'utf8')).toContain('FERRETRY_CHANNEL');
    expect(await readFile(join(HOME, 'CLAUDE.md'), 'utf8')).toContain('<channel source="ferretry">');
  });
});

/**
 * P0: loading Ferretry's channel makes Claude Code ask "Loading development channels" on every launch, and only a first
 * turn's delivery answered it, so a ferret started with no prompt (the app's New ferret) sat at that confirm with every
 * message held behind it. The launch itself asks the runner to answer THAT confirm before the start is reported.
 */
describe('the development-channels confirm is answered by the launch (ClaudeHarness.start)', () => {
  const launch = async (options: {
    readonly channels: boolean;
    readonly answer?: () => Promise<'answered' | 'absent'>;
    readonly method?: 'start' | 'resume';
  }) => {
    const { harness } = build({
      config: {
        file: () => ({ searchPaths: [], permissionMode: 'auto', channels: options.channels }),
        collection: () => new Map(),
      },
    });
    const asked: Array<readonly [string, string | undefined]> = [];
    const answering = {
      ...(runner({}) as unknown as Record<string, unknown>),
      answerDevChannels: async (handle: string, ferret?: string) => {
        asked.push([handle, ferret]);
        return await (options.answer ?? (async () => 'answered' as const))();
      },
    } as unknown as Runner;
    const input = spec({ parts: [{ kind: 'account', organizationType: 'claude_max' }] });
    const result =
      options.method === 'resume'
        ? await harness.resume(input, answering, { names: [] } as never, 'conv-resume')
        : await harness.start(input, answering, { names: [] } as never);
    return { result, asked };
  };

  for (const method of ['start', 'resume'] as const)
    test(`a launch (${method}) that loads the channel asks the runner to answer the confirm on its own pane, once`, async () => {
      const { result, asked } = await launch({ channels: true, method });

      expect(result.ok).toBe(true);
      expect(asked).toEqual([['%7', spec().ferret]]);
    });

  test('a launch with no channel never asks: there is no confirm to answer', async () => {
    const { result, asked } = await launch({ channels: false });

    expect(result.ok).toBe(true);
    expect(asked).toEqual([]);
  });

  test('a runner that cannot answer (the pane went, the bound passed) never fails the start', async () => {
    const { result, asked } = await launch({
      channels: true,
      answer: async () => {
        throw new Error('the ferret pane is no longer live');
      },
    });

    expect(result.ok).toBe(true);
    expect(asked).toHaveLength(1);
  });
});

describe('ClaudeHarness replyDraft (reply streaming)', () => {
  const RULE = '─'.repeat(100);
  const screen = (...block: string[]) =>
    ['❯ go', '', ...block, '', RULE, '❯ ', RULE, '  ⏸ manual mode on · esc to interrupt'].join('\n');
  const pane = (text: string, more: Partial<RunnerReplyPane> = {}): RunnerReplyPane => ({
    alive: true,
    dead: false,
    activeWork: true,
    columns: 100,
    screen: text,
    ...more,
  });
  const user = (at: string) =>
    JSON.stringify({ type: 'user', uuid: `u-${at}`, timestamp: at, message: { content: 'go' } });
  const assistant = (at: string, text: string) =>
    JSON.stringify({
      type: 'assistant',
      uuid: `a-${at}`,
      timestamp: at,
      message: { content: [{ type: 'text', text }] },
    });
  const TRANSCRIPT = 'projects/-work/conv-1.jsonl';
  const live = new AbortController().signal;

  test('offers no draft without a pane to read, at an idle or dead pane, or for an aborted ask', async () => {
    const without = build();
    expect(await without.harness.replyDraft(FERRET, live)).toBeUndefined();
    let shown: RunnerReplyPane | undefined = pane(screen('● hello'), { activeWork: false });
    const { harness } = build({ replyPane: async () => shown });
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
    shown = pane(screen('● hello'), { dead: true });
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
    shown = pane(screen('● hello'), { alive: false });
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
    shown = pane(screen('● hello'));
    expect(await harness.replyDraft(FERRET, AbortSignal.abort())).toBeUndefined();
    shown = undefined;
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
    shown = pane('no composer, no block');
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
  });

  test('drafts the block the pane paints, under an id of the turn and the replies it already holds', async () => {
    let shown = pane(screen('● Let me look around first.'));
    const { harness, writeHome } = build({ replyPane: async () => shown });
    await harness.start(spec(), runner({}), { names: [] } as never);
    // No transcript yet: nothing proves a turn, so there is no id for the block and nothing to tell it from a landed one.
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
    await writeHome(TRANSCRIPT, `${user('2026-12-17T10:00:00.000Z')}\n`);
    expect(await harness.replyDraft(FERRET, live)).toEqual({
      id: '2026-12-17T10:00:00.000Z:0',
      turn: '2026-12-17T10:00:00.000Z',
      text: 'Let me look around first.',
    });
    // The first block lands; the pane now paints the next one, which gets the next id.
    await writeHome(
      TRANSCRIPT,
      `${user('2026-12-17T10:00:00.000Z')}\n${assistant('2026-12-17T10:00:03.000Z', 'Let me look around first.')}\n`,
    );
    shown = pane(
      screen(
        '● Let me look around first.',
        '',
        '● Bash(ls)',
        '  ⎿  (No output)',
        '',
        '● <voice>Found it.</voice>',
        '',
        '  Two files.',
      ),
    );
    expect(await harness.replyDraft(FERRET, live)).toEqual({
      id: '2026-12-17T10:00:00.000Z:1',
      turn: '2026-12-17T10:00:00.000Z',
      text: '<voice>Found it.</voice>\n\nTwo files.',
    });
  });

  test('a screen older than the transcript is never the next block: replies that landed since are not drafted again', async () => {
    let shown = pane(screen('● Let me look around first.'));
    const { harness, writeHome } = build({ replyPane: async () => shown });
    await harness.start(spec(), runner({}), { names: [] } as never);
    const at = (second: number) => `2026-12-17T10:00:0${second}.000Z`;
    await writeHome(TRANSCRIPT, `${user(at(0))}\n`);
    expect((await harness.replyDraft(FERRET, live))?.id).toBe(`${at(0)}:0`);
    // Two replies land before the pane is painted again: the first still stands on it.
    const landed = [user(at(0)), assistant(at(3), 'Let me look around first.'), assistant(at(4), 'Two files here.')];
    await writeHome(TRANSCRIPT, `${landed.join('\n')}\n`);
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
    shown = pane(screen('● Two files here.'));
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
    shown = pane(screen('● Now the tests'));
    expect(await harness.replyDraft(FERRET, live)).toEqual({ id: `${at(0)}:2`, turn: at(0), text: 'Now the tests' });
    // The person's next message is in the transcript, and the last answer is still on the screen.
    shown = pane(screen('● Now the tests are green.'));
    await writeHome(
      TRANSCRIPT,
      `${[...landed, assistant(at(6), 'Now the tests are green.'), user(at(7))].join('\n')}\n`,
    );
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
  });

  test('a block the transcript already opens has landed, even through the mask, and is not drafted again', async () => {
    const { harness, writeHome } = build({
      replyPane: async () => pane(screen('● the key is ******, noted', '', '  and more words')),
    });
    await harness.start(spec(), runner({}), { names: [] } as never);
    await writeHome(
      TRANSCRIPT,
      `${user('2026-12-17T10:00:00.000Z')}\n${assistant('2026-12-17T10:00:03.000Z', 'The key is SECRET, noted\n\nand more words')}\n`,
    );
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
  });

  test('reads the transcript again only when its stamp moved, and a transcript it cannot read is no proof', async () => {
    const { harness, writeHome } = build({ replyPane: async () => pane(screen('● fresh words')) });
    await harness.start(spec(), runner({}), { names: [] } as never);
    await writeHome(TRANSCRIPT, `${user('2026-12-17T10:00:00.000Z')}\n`);
    const first = await harness.replyDraft(FERRET, live);
    expect(await harness.replyDraft(FERRET, live)).toEqual(first);
    await writeHome(
      TRANSCRIPT,
      `${user('2026-12-17T10:00:00.000Z')}\n${assistant('2026-12-17T10:00:05.000Z', 'fresh words')}\n`,
    );
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
    // A transcript whose newest window holds no user words (a long turn's start is behind the tail) names no turn: no draft,
    // never a shared id nor the last landed block drafted again.
    await writeHome(TRANSCRIPT, `${assistant('2026-12-17T10:00:05.000Z', 'something else')}\n`);
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
  });

  test('a record the harness wrote (the summary after a mid-turn compaction, a meta record) is not a turn start', async () => {
    const harnessUser = (at: string, flags: Record<string, unknown>) =>
      JSON.stringify({
        type: 'user',
        uuid: `h-${at}`,
        timestamp: at,
        ...flags,
        message: { content: 'This session is being continued from a previous conversation.' },
      });
    // The pane still paints the block that already landed (the screen is not repainted by a compaction).
    const { harness, writeHome } = build({ replyPane: async () => pane(screen('● Let me look around first.')) });
    await harness.start(spec(), runner({}), { names: [] } as never);
    const landed = `${user('2026-12-17T10:00:00.000Z')}\n${assistant('2026-12-17T10:00:03.000Z', 'Let me look around first.')}\n`;
    await writeHome(TRANSCRIPT, landed);
    expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
    for (const flags of [
      { isCompactSummary: true },
      { isMeta: true },
      { isSidechain: true },
      { isVisibleInTranscriptOnly: true },
      { origin: { kind: 'task-notification' } },
    ]) {
      await writeHome(TRANSCRIPT, `${landed}${harnessUser('2026-12-17T10:00:05.000Z', flags)}\n`);
      // Still the same turn and the same landed block: it is not drafted again.
      expect(await harness.replyDraft(FERRET, live)).toBeUndefined();
    }
    // The next block of the same turn is drafted under the turn's own id, with the landed count unchanged by the summary.
    const { harness: next, writeHome: writeNext } = build({
      replyPane: async () => pane(screen('● Two files found.')),
    });
    await next.start(spec(), runner({}), { names: [] } as never);
    await writeNext(TRANSCRIPT, `${landed}${harnessUser('2026-12-17T10:00:05.000Z', { isCompactSummary: true })}\n`);
    expect(await next.replyDraft(FERRET, live)).toEqual({
      id: '2026-12-17T10:00:00.000Z:1',
      turn: '2026-12-17T10:00:00.000Z',
      text: 'Two files found.',
    });
    // A person's message after the compaction starts the next turn as ever.
    await writeNext(TRANSCRIPT, `${landed}${user('2026-12-17T10:01:00.000Z')}\n`);
    expect(await next.replyDraft(FERRET, live)).toEqual({
      id: '2026-12-17T10:01:00.000Z:0',
      turn: '2026-12-17T10:01:00.000Z',
      text: 'Two files found.',
    });
  });
});
