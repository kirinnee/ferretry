/**
 * Claude Code on the shared history pool (docs/design/shared-history.md): the REAL kernel roots over a temp folder, so the
 * links, the moves into the pool and every refusal are the production ones. What is proved: each history entry of a home
 * becomes a link to the plugin's one pool; a relaunch leaves a correct link alone; two ferrets' real `projects/<slug>/`
 * folders merge into the pool and a name the pool already holds is kept aside, never overwritten; a pooling that cannot
 * be made lets the launch go on with one sentence; a conversation any ferret wrote is found (and resumed) through the
 * pool; and copy-on-link reads the owner's history and never writes it.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LaunchRefusal, type LaunchSpec, type Runner, type RunSpec } from '@ferretry/core-ferrets/contract';
import type { FencedPath, FerretId, RootsPort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { type Instant, ok } from '@ferretry/std';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { ownTranscriptRoots } from '../../../../core/kernel/host/hosted/adapters/real.ts';
import { ensureInternalRootBases, rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import {
  CLAUDE_CODE_AGENT_HOMES,
  CLAUDE_CODE_HISTORY_ENTRIES,
  CLAUDE_CODE_HISTORY_POOL,
  CLAUDE_CODE_LAUNCH_SETTINGS,
} from '../../contract/index.ts';
import { ClaudeHarness } from '../../daemon/adapters/claude-harness.ts';
import { PaneDirectory } from '../../daemon/adapters/tmux-pane.ts';

const CONVERSATION = '0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21';
const T = '2026-11-01T10:00:00.000Z' as Instant;
let fixture: string;
let fyHome: string;
let owner: string;
const messages: string[] = [];

beforeEach(async () => {
  messages.length = 0;
  fixture = await mkdtemp(join(tmpdir(), 'claude-pool-'));
  fyHome = join(fixture, 'fy-home');
  owner = join(fixture, 'owner/.claude');
  await mkdir(owner, { recursive: true });
  await mkdir(join(fyHome, 'state/claude-code/agent-homes'), { recursive: true });
  for (const folder of ['', 'state', 'state/claude-code', 'state/claude-code/agent-homes'])
    await chmod(join(fyHome, folder), 0o700);
  // The daemon makes every base at boot, the pool's among them (for a plugin that declares one).
  await ensureInternalRootBases(
    nodeFs(() => crypto.randomUUID()),
    { home: fyHome, plugin: 'claude-code' },
    ['agent-homes', 'harness-history'],
    { historyPool: POOL_PERMISSION, stateFiles: [CLAUDE_CODE_AGENT_HOMES, CLAUDE_CODE_HISTORY_POOL] },
  );
});
afterEach(async () => {
  await rm(fixture, { recursive: true, force: true });
});

const POOL_PERMISSION = { state: CLAUDE_CODE_HISTORY_POOL.name, entries: CLAUDE_CODE_HISTORY_ENTRIES };
const homeOf = (ferret: string) => join(fyHome, 'state/claude-code/agent-homes', ferret);
const pool = (...parts: string[]) => join(fyHome, 'state/claude-code/history-pool', ...parts);

/** The harness over the real roots; `pooled: false` declares no pool (a plugin the kernel does not let pool). */
function build(
  options: {
    pooled?: boolean;
    beforeMove?: (from: FencedPath, to: FencedPath) => void | Promise<void>;
    afterMove?: () => void;
  } = {},
) {
  const fs = nodeFs(() => crypto.randomUUID());
  const realRoots = rootsPortFor(
    fs,
    { home: fyHome, plugin: 'claude-code', worktrees: join(fixture, 'worktrees') },
    ['agent-homes', 'harness-history'],
    () => undefined,
    options.pooled === false
      ? {}
      : { historyPool: POOL_PERMISSION, stateFiles: [CLAUDE_CODE_AGENT_HOMES, CLAUDE_CODE_HISTORY_POOL] },
  );
  const moves: { from: FencedPath; to: FencedPath }[] = [];
  const roots: RootsPort = {
    ...realRoots,
    root: (name, scope) => {
      const home = realRoots.root(name, scope);
      if (name !== 'agent-homes') return home;
      return {
        ...home,
        async moveToHistoryPool(from, pool, to) {
          moves.push({ from, to });
          await options.beforeMove?.(from, to);
          await home.moveToHistoryPool(from, pool, to);
          options.afterMove?.();
        },
      };
    },
  };
  const harness = new ClaudeHarness({
    selected: async () => ({ settings: { has: () => true }, hooks: { has: () => true } }) as never,
    roots,
    config: {
      fileState: () => ({ state: 'valid', inEffect: true, sentences: [] }),
      file: () => ({ searchPaths: [], permissionMode: 'auto' }),
      collection: () => new Map(),
    } as never,
    state: new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]),
    spawn: { run: async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }) } as never,
    clock: { sleep: async () => {}, after: () => () => {}, nowMs: () => Date.now() } as never,
    redaction: { read: async (fn: (scope: unknown) => unknown) => await fn({ text: (s: string) => s }) } as never,
    location: {
      locate: async () => ({ outcome: 'located', path: '/opt/bin/claude', rule: 'x', declaredBy: 'PATH' }),
    } as never,
    probe: { version: async () => ({ state: 'ok', version: '2.1.220' }) } as never,
    update: { names: [] } as never,
    panes: new PaneDirectory(),
    permission: { names: [] } as never,
    dialog: { names: [] } as never,
    newConversationId: () => CONVERSATION,
    historyHome: async () => owner,
    warn: message => void messages.push(message),
  });
  return { harness, fs, moves };
}

const spec = (ferret: string, more: Record<string, unknown> = {}): LaunchSpec =>
  ({
    ferret: ferret as FerretId,
    name: ferret,
    role: 'lead',
    harness: 'claude-code',
    folder: '/work',
    home: homeOf(ferret),
    instructions: [],
    parts: [],
    ...more,
  }) as unknown as LaunchSpec;

const runner = (seen: RunSpec[] = []): Runner =>
  ({
    key: 'tmux',
    start: async (spec: RunSpec) => {
      seen.push(spec);
      return ok({ handle: '%7', startedAt: T });
    },
    stop: async () => {},
  }) as unknown as Runner;

const exists = async (path: string) => (await lstat(path).catch(() => undefined)) !== undefined;

describe('Claude Code and the shared history pool', () => {
  test('a launch links every history entry of the home to the one pool, and leaves a correct link alone next time', async () => {
    const { harness } = build();
    await harness.prepareHome(spec('f1'));
    for (const { name } of CLAUDE_CODE_HISTORY_ENTRIES) {
      expect((await lstat(join(homeOf('f1'), name))).isSymbolicLink()).toBe(true);
      expect(await readlink(join(homeOf('f1'), name))).toEndWith(`/state/claude-code/history-pool/${name}`);
    }
    expect((await lstat(pool('projects'))).isDirectory()).toBe(true);
    expect((await lstat(pool('history.jsonl'))).isFile()).toBe(true);
    // Not a history entry: the ferret's own, a real file, never a link.
    expect((await lstat(join(homeOf('f1'), 'settings.json'))).isSymbolicLink()).toBe(false);
    // A second preparation (every start and resume) is quiet and changes no link.
    const before = await Promise.all(CLAUDE_CODE_HISTORY_ENTRIES.map(e => readlink(join(homeOf('f1'), e.name))));
    await harness.prepareHome(spec('f1'));
    expect(await Promise.all(CLAUDE_CODE_HISTORY_ENTRIES.map(e => readlink(join(homeOf('f1'), e.name))))).toEqual(
      before,
    );
    expect(messages).toEqual([]);
  });

  test('two ferrets that already hold real projects folders merge into the pool; a name the pool has is kept aside, never overwritten', async () => {
    for (const ferret of ['f1', 'f2']) await mkdir(join(homeOf(ferret), 'projects/-work'), { recursive: true });
    await writeFile(join(homeOf('f1'), 'projects/-work/a.jsonl'), 'a from f1\n');
    await writeFile(join(homeOf('f1'), 'projects/-work/same.jsonl'), 'same, f1\n');
    await writeFile(join(homeOf('f2'), 'projects/-work/b.jsonl'), 'b from f2\n');
    await writeFile(join(homeOf('f2'), 'projects/-work/same.jsonl'), 'same, f2\n');
    await mkdir(join(homeOf('f2'), 'projects/-other'), { recursive: true });
    await writeFile(join(homeOf('f2'), 'projects/-other/c.jsonl'), 'c from f2\n');
    const { harness } = build();
    await harness.prepareHome(spec('f1'));
    await harness.prepareHome(spec('f2'));
    // Both homes read every conversation through their `projects` link.
    for (const ferret of ['f1', 'f2']) {
      expect((await lstat(join(homeOf(ferret), 'projects'))).isSymbolicLink()).toBe(true);
      expect(await readFile(join(homeOf(ferret), 'projects/-work/a.jsonl'), 'utf8')).toBe('a from f1\n');
      expect(await readFile(join(homeOf(ferret), 'projects/-work/b.jsonl'), 'utf8')).toBe('b from f2\n');
      expect(await readFile(join(homeOf(ferret), 'projects/-other/c.jsonl'), 'utf8')).toBe('c from f2\n');
    }
    // First in the pool stays; the second one's file is kept aside under its ferret, byte for byte.
    expect(await readFile(pool('projects/-work/same.jsonl'), 'utf8')).toBe('same, f1\n');
    expect(await readFile(pool('.conflicts/f2/projects/-work/same.jsonl'), 'utf8')).toBe('same, f2\n');
    expect(messages.join('\n')).toContain('kept in the pool');
    // No real `projects` folder is left behind in either home.
    expect((await readdir(homeOf('f2'))).filter(name => name.startsWith('projects'))).toEqual(['projects']);
  });

  test('a pooling that cannot be made lets the launch go on with the ferret’s own history, and says so in one sentence', async () => {
    await mkdir(join(homeOf('f1'), 'projects/-work'), { recursive: true });
    await writeFile(join(homeOf('f1'), 'projects/-work/mine.jsonl'), 'mine\n');
    const { harness } = build({ pooled: false });
    const plan = await harness.prepareHome(spec('f1'));
    expect(plan.files.length).toBeGreaterThan(0);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('goes on with its own history');
    // Nothing of the home was touched.
    expect((await lstat(join(homeOf('f1'), 'projects'))).isDirectory()).toBe(true);
    expect(await readFile(join(homeOf('f1'), 'projects/-work/mine.jsonl'), 'utf8')).toBe('mine\n');
    const started = await harness.start(spec('f1'), runner(), { names: [] } as never);
    expect(started.ok).toBe(true);
  });

  for (const unsafe of ['hardlink', 'stale symlink'] as const) {
    test(`preflight finds a nested ${unsafe} after a valid transcript before any move, then launches with its own history`, async () => {
      const project = join(homeOf('f1'), 'projects/-work');
      await mkdir(join(project, 'z-nested'), { recursive: true });
      await mkdir(pool('projects/-work/z-nested'), { recursive: true });
      const transcript = join(project, `${CONVERSATION}.jsonl`);
      await writeFile(transcript, 'the original conversation\n');
      const unsafePath = join(project, 'z-nested/unsafe.jsonl');
      if (unsafe === 'hardlink') {
        const other = join(fixture, 'synthetic-shared-file');
        await writeFile(other, 'synthetic linked bytes\n');
        await link(other, unsafePath);
      } else await symlink('missing-local.jsonl', unsafePath);
      const { harness, moves } = build();
      await harness.prepareHome(spec('f1'));
      expect(moves).toEqual([]);
      expect(await readFile(transcript, 'utf8')).toBe('the original conversation\n');
      expect(await exists(pool(`projects/-work/${CONVERSATION}.jsonl`))).toBe(false);
      expect((await lstat(join(homeOf('f1'), 'projects'))).isDirectory()).toBe(true);
      expect(messages.join('\n')).toContain(unsafe === 'hardlink' ? 'hard_link' : 'link_escape');
      const seen: RunSpec[] = [];
      const started = await harness.resume(spec('f1'), runner(seen), { names: [] } as never, CONVERSATION);
      expect(started.ok).toBe(true);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.command).toContain(CONVERSATION);
      expect(moves).toEqual([]);
      expect(await readFile(transcript, 'utf8')).toBe('the original conversation\n');
      expect(await exists(join(homeOf('f1'), '.history-pool-pending-projects'))).toBe(false);
    });
  }

  test('a transcript backup name containing @ is pooled intact', async () => {
    const relative = `projects/-work/${CONVERSATION}.jsonl@backup`;
    await mkdir(join(homeOf('f1'), 'projects/-work'), { recursive: true });
    await writeFile(join(homeOf('f1'), relative), 'backup conversation\n');
    const { harness } = build();
    await harness.prepareHome(spec('f1'));
    expect(await readFile(pool(relative), 'utf8')).toBe('backup conversation\n');
    expect((await lstat(join(homeOf('f1'), 'projects'))).isSymbolicLink()).toBe(true);
    expect(messages).toEqual([]);
  });

  test('concurrent homes with the same slug and filename preserve both transcripts using conflicts', async () => {
    const relative = 'projects/-same/same.jsonl';
    await mkdir(pool('projects/-same'), { recursive: true });
    for (const ferret of ['f1', 'f2']) {
      await mkdir(join(homeOf(ferret), 'projects/-same'), { recursive: true });
      await writeFile(join(homeOf(ferret), relative), `from ${ferret}\n`);
    }
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { harness } = build({
      beforeMove: async (_from, to) => {
        if (to !== pool(relative)) return;
        if (++arrived === 2) release();
        await gate;
      },
    });
    await Promise.all([harness.prepareHome(spec('f1')), harness.prepareHome(spec('f2'))]);
    expect(arrived).toBe(2);
    const kept = [await readFile(pool(relative), 'utf8')];
    for (const ferret of ['f1', 'f2']) {
      const conflict = await readFile(pool(`.conflicts/${ferret}/${relative}`), 'utf8').catch(() => undefined);
      if (conflict !== undefined) kept.push(conflict);
      expect((await lstat(join(homeOf(ferret), 'projects'))).isSymbolicLink()).toBe(true);
    }
    expect(kept.sort()).toEqual(['from f1\n', 'from f2\n']);
    expect(messages.join('\n')).toContain('kept in the pool');
  });

  for (const existingJournal of [false, true]) {
    test(`an own history.jsonl is kept whole in conflicts when the pooled journal ${existingJournal ? 'exists' : 'is absent'}`, async () => {
      await mkdir(homeOf('f1'), { recursive: true });
      await writeFile(join(homeOf('f1'), 'history.jsonl'), 'own journal\n');
      if (existingJournal) await writeFile(pool('history.jsonl'), 'pooled journal\n');
      const { harness } = build();
      await harness.prepareHome(spec('f1'));
      expect(await readFile(pool('history.jsonl'), 'utf8')).toBe(existingJournal ? 'pooled journal\n' : '');
      expect(await readFile(pool('.conflicts/f1/history.jsonl'), 'utf8')).toBe('own journal\n');
      expect((await lstat(join(homeOf('f1'), 'history.jsonl'))).isSymbolicLink()).toBe(true);
    });
  }

  for (const blockedRetry of [false, true]) {
    test(`a second move fault refuses launch and ${blockedRetry ? 'a later zero-move preflight refusal keeps the pending marker until retry' : 'the next launch retries to completion'}`, async () => {
      const project = join(homeOf('f1'), 'projects/-work');
      await mkdir(project, { recursive: true });
      await mkdir(pool('projects/-work'), { recursive: true });
      await writeFile(join(project, 'a.jsonl'), 'first conversation\n');
      await writeFile(join(project, 'b.jsonl'), 'second conversation\n');
      let attempts = 0;
      const { harness } = build({
        beforeMove: () => {
          if (++attempts === 2) throw new Error('synthetic second-move fault');
        },
      });
      const seen: RunSpec[] = [];
      const start = () => harness.start(spec('f1'), runner(seen), { names: [] } as never);
      await expect(start()).rejects.toBeInstanceOf(LaunchRefusal);
      expect(seen).toEqual([]);
      expect(attempts).toBe(2);
      expect(await readFile(pool('projects/-work/a.jsonl'), 'utf8')).toBe('first conversation\n');
      expect(await readFile(join(project, 'b.jsonl'), 'utf8')).toBe('second conversation\n');
      const marker = join(homeOf('f1'), '.history-pool-pending-projects');
      expect(await exists(marker)).toBe(true);
      if (blockedRetry) {
        const stale = join(project, 'z-stale.jsonl');
        await symlink('missing-local.jsonl', stale);
        await expect(start()).rejects.toBeInstanceOf(LaunchRefusal);
        expect(seen).toEqual([]);
        expect(attempts).toBe(2);
        expect(await exists(marker)).toBe(true);
        expect(await readFile(join(project, 'b.jsonl'), 'utf8')).toBe('second conversation\n');
        await rm(stale);
      }
      expect((await start()).ok).toBe(true);
      expect(seen).toHaveLength(1);
      expect(await readFile(pool('projects/-work/a.jsonl'), 'utf8')).toBe('first conversation\n');
      expect(await readFile(pool('projects/-work/b.jsonl'), 'utf8')).toBe('second conversation\n');
      expect((await lstat(join(homeOf('f1'), 'projects'))).isSymbolicLink()).toBe(true);
      expect(await exists(marker)).toBe(false);
    });
  }

  test('a first move that lands then rejects refuses launch, and retry links the preserved transcript and resumes', async () => {
    const relative = `projects/-work/${CONVERSATION}.jsonl`;
    await mkdir(join(homeOf('f1'), 'projects/-work'), { recursive: true });
    await writeFile(join(homeOf('f1'), relative), 'the original conversation\n');
    let failOnce = true;
    const { harness, moves } = build({
      afterMove: () => {
        if (!failOnce) return;
        failOnce = false;
        throw new Error('synthetic rejection after the real move landed');
      },
    });
    const seen: RunSpec[] = [];
    const resume = () => harness.resume(spec('f1'), runner(seen), { names: [] } as never, CONVERSATION);
    await expect(resume()).rejects.toBeInstanceOf(LaunchRefusal);
    expect(seen).toEqual([]);
    expect(moves).toHaveLength(1);
    expect(await exists(join(homeOf('f1'), relative))).toBe(false);
    expect(await readFile(pool(relative), 'utf8')).toBe('the original conversation\n');
    const marker = join(homeOf('f1'), '.history-pool-pending-projects');
    expect(await exists(marker)).toBe(true);
    expect((await resume()).ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.command).toContain(CONVERSATION);
    expect(moves).toHaveLength(1);
    expect((await lstat(join(homeOf('f1'), 'projects'))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(homeOf('f1'), relative), 'utf8')).toBe('the original conversation\n');
    expect(await exists(marker)).toBe(false);
  });

  describe('the files Claude reads at a start (`session-env`)', () => {
    const ours = `function pkill { '/some/own/pkill' "$@"; }\nfunction killall { '/some/own/killall' "$@"; }\n`;
    const grown = `export LANTERN=1\n${ours.repeat(4000)}export KETTLE=1\n`;
    const resume = async (harness: ClaudeHarness, seen: RunSpec[] = []) =>
      await harness.resume(spec('f1'), runner(seen), { names: [] } as never, CONVERSATION);

    test('what our start hooks left there again and again is out before Claude starts on that conversation; every other line, name and conversation stays', async () => {
      const mine = pool('session-env', CONVERSATION);
      const other = pool('session-env', '1c8f5d2b-2e3a-4d4c-8b9f-8a7e6d5c4b32');
      for (const folder of [mine, other]) {
        await mkdir(folder, { recursive: true });
        await writeFile(join(folder, 'sessionstart-hook-1.sh'), grown, { mode: 0o640 });
      }
      await writeFile(join(mine, 'notes.sh'), grown);
      await writeFile(join(fixture, 'elsewhere.sh'), grown);
      await symlink(join(fixture, 'elsewhere.sh'), join(mine, 'sessionstart-hook-2.sh'));
      const seen: RunSpec[] = [];
      expect((await resume(build().harness, seen)).ok).toBe(true);
      expect(seen).toHaveLength(1);
      expect(await readFile(join(mine, 'sessionstart-hook-1.sh'), 'utf8')).toBe('export LANTERN=1\nexport KETTLE=1\n');
      for (const file of [join(other, 'sessionstart-hook-1.sh'), join(mine, 'notes.sh'), join(fixture, 'elsewhere.sh')])
        expect(await readFile(file, 'utf8')).toBe(grown);
      expect(messages).toEqual([]);
    });

    test('a home whose history was never pooled has them in its own folder, and a file that cannot be tidied is one sentence, never a start that fails', async () => {
      const own = join(homeOf('f1'), 'session-env', CONVERSATION);
      await mkdir(own, { recursive: true });
      await writeFile(join(own, 'sessionstart-hook-0.sh'), grown);
      const { harness } = build({ pooled: false });
      expect((await resume(harness)).ok).toBe(true);
      expect(await readFile(join(own, 'sessionstart-hook-0.sh'), 'utf8')).toBe('export LANTERN=1\nexport KETTLE=1\n');
      messages.length = 0;
      await writeFile(join(own, 'sessionstart-hook-0.sh'), 'x'.repeat(9 * 1024 * 1024));
      expect((await resume(harness)).ok).toBe(true);
      expect(messages.filter(message => message.includes('could not be tidied'))).toHaveLength(1);
    });
  });

  test('historySources exposes pooled transcripts once through read-only entries, stat and read', async () => {
    const { harness } = build();
    await harness.prepareHome(spec('f1'));
    await harness.prepareHome(spec('f2'));
    const relative = `projects/-work/${CONVERSATION}.jsonl`;
    const text = 'pooled conversation\n';
    await mkdir(join(homeOf('f1'), 'projects/-work'), { recursive: true });
    await writeFile(join(homeOf('f1'), relative), text);
    const sources = await harness.historySources();
    const pools = sources.filter(source => source.kind === 'pool');
    expect(pools).toHaveLength(1);
    const source = pools[0];
    if (source === undefined) throw new Error('the pool history source is missing');
    expect(source.label).toBe('pool');
    expect(Object.keys(source.files).sort()).toEqual(['entries', 'read', 'stat']);
    expect((await source.files.entries('projects/-work')).map(entry => entry.name)).toEqual([`${CONVERSATION}.jsonl`]);
    expect((await source.files.stat(relative))?.size).toBe(Buffer.byteLength(text));
    expect(new TextDecoder().decode(await source.files.read(relative, 0, Buffer.byteLength(text)))).toBe(text);
    const homes = sources.filter(source => source.kind === 'ferret-home');
    expect(homes).toHaveLength(2);
    for (const home of homes) {
      expect(await home.files.entries('projects/-work')).toEqual([]);
      expect(await home.files.stat(relative)).toBeUndefined();
      expect(await home.files.read(relative, 0, Buffer.byteLength(text))).toBeUndefined();
    }
  });

  test('hasConversation finds a conversation another ferret wrote, through the pool, and proves an unknown one absent', async () => {
    const { harness } = build();
    await harness.prepareHome(spec('f1'));
    await harness.prepareHome(spec('f2'));
    // f1 writes a conversation (Claude writes through its `projects` link into the pool).
    await mkdir(join(homeOf('f1'), 'projects/-work'), { recursive: true });
    await writeFile(join(homeOf('f1'), `projects/-work/${CONVERSATION}.jsonl`), '{"type":"user"}\n');
    expect(await harness.hasConversation(spec('f2'), CONVERSATION)).toBe(true);
    // Under another spelling of the folder: Claude may still find it, so the harness will not say it is absent.
    await mkdir(join(homeOf('f1'), 'projects/-elsewhere'), { recursive: true });
    await writeFile(join(homeOf('f1'), 'projects/-elsewhere/1c8f5d2b-2e3a-4d4c-8b9f-8a7e6d5c4b32.jsonl'), '{}\n');
    expect(await harness.hasConversation(spec('f2'), '1c8f5d2b-2e3a-4d4c-8b9f-8a7e6d5c4b32')).toBeUndefined();
    expect(await harness.hasConversation(spec('f2'), '2d9a6e3c-3f4b-4e5d-9ca0-9b8f7e6d5c43')).toBe(false);
  });

  test('a pooled ferret reads the transcript of its own conversation through the pool', async () => {
    const { harness } = build();
    await harness.start(spec('f1'), runner(), { names: [] } as never);
    await mkdir(join(homeOf('f1'), 'projects/-work'), { recursive: true });
    await writeFile(
      join(homeOf('f1'), `projects/-work/${CONVERSATION}.jsonl`),
      `${JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-11-01T10:00:00.000Z', message: { role: 'user', content: 'hi' } })}\n`,
    );
    const stamp = await harness.transcriptStamp('f1' as FerretId);
    expect(stamp?.size).toBeGreaterThan(0);
    expect((await harness.transcript.read('f1' as FerretId)).length).toBeGreaterThan(0);
    // The Tail host (the chat and voice read from it) may open the very file the roster names, and nothing else of the pool.
    const readable = (file: string): boolean =>
      ownTranscriptRoots(join(fixture, 'owner'), fyHome).some(root => file.startsWith(`${root}/`));
    expect(readable(stamp?.file ?? '')).toBe(true);
    expect(readable(pool('history.jsonl'))).toBe(false);
  });

  test('copy-on-link copies the owner’s transcript into the pool at the same path and never touches the original', async () => {
    await mkdir(join(owner, 'projects/-work'), { recursive: true });
    const source = join(owner, `projects/-work/${CONVERSATION}.jsonl`);
    await writeFile(source, '{"type":"user","message":{"role":"user","content":"mine"}}\n');
    await utimes(source, new Date('2026-10-01T00:00:00Z'), new Date('2026-10-01T00:00:00Z'));
    const before = {
      bytes: await readFile(source),
      stat: await stat(source),
      names: await readdir(join(owner, 'projects/-work')),
    };
    const { harness } = build();
    await harness.prepareHome(spec('f1'));
    const copied = await harness.importConversation({
      id: CONVERSATION,
      source: `projects/-work/${CONVERSATION}.jsonl`,
    });
    expect(copied.ok).toBe(true);
    expect(await readFile(pool(`projects/-work/${CONVERSATION}.jsonl`))).toEqual(before.bytes);
    // The original: same bytes, same mtime, same inode, nothing added beside it, never a link.
    const after = await stat(source);
    expect(await readFile(source)).toEqual(before.bytes);
    expect(after.mtimeMs).toBe(before.stat.mtimeMs);
    expect(after.ino).toBe(before.stat.ino);
    expect((await lstat(source)).isSymbolicLink()).toBe(false);
    expect(await readdir(join(owner, 'projects/-work'))).toEqual(before.names);
    expect(await readdir(owner)).toEqual(['projects']);
    // The ferret now resumes the copy rather than starting anew.
    expect(await harness.hasConversation(spec('f1'), CONVERSATION)).toBe(true);
    // Asked again, a name the pool holds is never overwritten (the pooled copy may have moved on).
    await writeFile(pool(`projects/-work/${CONVERSATION}.jsonl`), 'the ferret continued\n');
    expect(
      (await harness.importConversation({ id: CONVERSATION, source: `projects/-work/${CONVERSATION}.jsonl` })).ok,
    ).toBe(true);
    expect(await readFile(pool(`projects/-work/${CONVERSATION}.jsonl`), 'utf8')).toBe('the ferret continued\n');
  });

  test('a copy whose start was refused is taken back, so the next try copies the owner’s file as it is then; a used one stays', async () => {
    await mkdir(join(owner, 'projects/-work'), { recursive: true });
    const source = join(owner, `projects/-work/${CONVERSATION}.jsonl`);
    const copy = pool(`projects/-work/${CONVERSATION}.jsonl`);
    const input = { id: CONVERSATION, source: `projects/-work/${CONVERSATION}.jsonl` };
    await writeFile(source, '{"type":"session-owner","accountUuid":"acct-a","organizationUuid":"org-a"}\n');
    const { harness } = build();
    // Asked for a ferret that has no home yet, as a first launch is: the pool copy is judged, not waved through.
    expect((await harness.importConversation(input)).ok).toBe(true);
    expect(await harness.resumeRefusal(spec('unborn'), CONVERSATION)).toMatch(/belongs to a Claude account/u);
    await harness.takeBackImport(CONVERSATION);
    expect(await exists(copy)).toBe(false);
    expect(await readFile(source, 'utf8')).toContain('acct-a');

    await writeFile(source, '{"type":"user","message":{"role":"user","content":"newer"}}\n');
    expect((await harness.importConversation(input)).ok).toBe(true);
    expect(await readFile(copy, 'utf8')).toContain('newer');
    expect(await harness.resumeRefusal(spec('unborn'), CONVERSATION)).toBeUndefined();
    // Somebody wrote to it since: it is no longer only a copy, so it stays. Nor is one ever removed twice, or one not made here.
    await writeFile(copy, 'a ferret went on here\n');
    await harness.takeBackImport(CONVERSATION);
    await harness.takeBackImport(CONVERSATION);
    await harness.takeBackImport('never-imported');
    expect(await readFile(copy, 'utf8')).toBe('a ferret went on here\n');
  });

  test('copy-on-link refuses a source that is not this harness’s transcript of that id, and a file that is gone', async () => {
    const { harness } = build();
    await harness.prepareHome(spec('f1'));
    for (const source of [
      `../projects/-work/${CONVERSATION}.jsonl`,
      `projects/-work/other-${CONVERSATION}.jsonl`,
      `settings.json`,
      `projects/-work/${CONVERSATION}.jsonl/../x`,
      `.credentials.json`,
    ]) {
      const refused = await harness.importConversation({ id: CONVERSATION, source });
      expect(refused.ok).toBe(false);
    }
    const gone = await harness.importConversation({ id: CONVERSATION, source: `projects/-work/${CONVERSATION}.jsonl` });
    expect(gone).toMatchObject({ ok: false });
    expect(await exists(pool('projects/-work'))).toBe(false);
  });
});

test('copy-on-link with an unavailable pool refuses without changing the owner transcript', async () => {
  await mkdir(join(owner, 'projects/-work'), { recursive: true });
  const source = join(owner, `projects/-work/${CONVERSATION}.jsonl`);
  const original = '{"type":"user","message":{"role":"user","content":"owner original"}}\n';
  await writeFile(source, original);
  const { harness } = build({ pooled: false });
  expect(
    await harness.importConversation({ id: CONVERSATION, source: `projects/-work/${CONVERSATION}.jsonl` }),
  ).toEqual({ ok: false, error: { reason: 'The conversation could not be copied.' } });
  expect(await readFile(source, 'utf8')).toBe(original);
});
