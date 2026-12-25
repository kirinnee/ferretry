/**
 * Moving a Claude ferret that ran HELPERS (the Agent tool) onto another Claude login. Claude keeps each helper's transcript in
 * `<conversation>/subagents/agent-<id>.jsonl` and `.meta.json`; those files hold no owner record, and a copy resumed without them goes
 * on, so a missing file is no reason to refuse. A copy carries the files that are there under the new id, written before the main
 * copy gets its name. Refused, before anything is written: a helper that may still run, a link or an odd file under a helper name,
 * too many files, too many bytes, a file that changes while it is read. REAL kernel roots over a temp folder and SYNTHETIC
 * transcripts only.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  appendFile,
  link,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchSpec, Runner } from '@ferretry/core-ferrets/contract';
import type { FerretId, RootHandle } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { ok } from '@ferretry/std';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { ensureInternalRootBases, rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import {
  CLAUDE_CODE_AGENT_HOMES,
  CLAUDE_CODE_HISTORY_ENTRIES,
  CLAUDE_CODE_HISTORY_POOL,
  CLAUDE_CODE_LAUNCH_SETTINGS,
} from '../../contract/index.ts';
import { ClaudeHarness } from '../../daemon/adapters/claude-harness.ts';
import { PaneDirectory } from '../../daemon/adapters/tmux-pane.ts';

const SOURCE = '0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21';
const NEW_ID = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const FOLDER = '/work/app';
const A = { accountUuid: 'acct-a', organizationUuid: 'org-a' };
const B = { accountUuid: 'acct-b', organizationUuid: 'org-b' };
const POOL = { state: CLAUDE_CODE_HISTORY_POOL.name, entries: CLAUDE_CODE_HISTORY_ENTRIES };
/** The same roots, except the history pool handle is the one `wrap` makes of the real one (a fault is planted in it). */
const withPool = <T extends { historyPool(): RootHandle }>(roots: T, wrap: (pool: RootHandle) => RootHandle): T => ({
  ...roots,
  historyPool: () => wrap(roots.historyPool()),
});
let fixture: string;
let fyHome: string;

const homeOf = (ferret: string) => join(fyHome, 'state/claude-code/agent-homes', ferret);
const spelled = (folder: string) => folder.replaceAll(/[^a-zA-Z0-9]/gu, '-');
const poolFile = (id: string) =>
  join(fyHome, 'state/claude-code/history-pool/projects', spelled(FOLDER), `${id}.jsonl`);

beforeEach(async () => {
  fixture = await mkdtemp(join(tmpdir(), 'claude-account-move-'));
  fyHome = join(fixture, 'fy-home');
  await mkdir(join(fyHome, 'state/claude-code/agent-homes'), { recursive: true });
  for (const folder of ['', 'state', 'state/claude-code', 'state/claude-code/agent-homes'])
    await chmod(join(fyHome, folder), 0o700);
  await ensureInternalRootBases(
    nodeFs(() => crypto.randomUUID()),
    { home: fyHome, plugin: 'claude-code' },
    ['agent-homes', 'harness-history'],
    { historyPool: POOL, stateFiles: [CLAUDE_CODE_AGENT_HOMES, CLAUDE_CODE_HISTORY_POOL] },
  );
});
afterEach(async () => {
  await rm(fixture, { recursive: true, force: true });
});

function build(
  state = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]),
  wrapPool?: (pool: RootHandle) => RootHandle,
  newId = NEW_ID,
) {
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: fyHome, plugin: 'claude-code', worktrees: join(fixture, 'worktrees') },
    ['agent-homes', 'harness-history'],
    () => undefined,
    { historyPool: POOL, stateFiles: [CLAUDE_CODE_AGENT_HOMES, CLAUDE_CODE_HISTORY_POOL] },
  );
  return new ClaudeHarness({
    selected: async () => ({ settings: { has: () => true }, hooks: { has: () => true } }) as never,
    roots: wrapPool === undefined ? roots : withPool(roots, wrapPool),
    config: {
      fileState: () => ({ state: 'valid', inEffect: true, sentences: [] }),
      file: () => ({ searchPaths: [], permissionMode: 'auto' }),
      collection: () => new Map(),
    } as never,
    state,
    spawn: {
      run: async () => {
        return { exitCode: 0, signal: null, stdout: '', stderr: '' };
      },
    } as never,
    clock: { sleep: async () => {}, after: () => () => {}, nowMs: () => Date.now() } as never,
    redaction: { read: async (fn: (scope: unknown) => unknown) => await fn({ text: (s: string) => s }) } as never,
    location: {
      locate: async () => ({ outcome: 'located', path: '/opt/bin/claude', rule: 'x', declaredBy: 'PATH' }),
    } as never,
    probe: { version: async () => ({ state: 'ok', version: '2.1.327' }) } as never,
    update: {} as never,
    panes: new PaneDirectory(),
    permission: {} as never,
    dialog: {} as never,
    newConversationId: () => newId,
    historyHome: async () => join(fixture, 'owner/.claude'),
  });
}

const spec = (more: Record<string, unknown> = {}): LaunchSpec =>
  ({
    ferret: 'mover' as FerretId,
    name: 'mover',
    role: 'lead',
    harness: 'claude-code',
    folder: FOLDER,
    home: homeOf('mover'),
    instructions: [],
    parts: [],
    ...more,
  }) as unknown as LaunchSpec;

const turn = (n: number, role: 'user' | 'assistant') => ({
  type: role,
  uuid: `${role}${n}`,
  sessionId: SOURCE,
  timestamp: '2026-11-01T10:00:00.000Z',
  message: { role, content: role === 'user' ? `question ${n}` : [{ type: 'text', text: `answer ${n}` }] },
});
const owner = (who: typeof A, sessionId = SOURCE) => ({ type: 'session-owner', ...who, sessionId });

/** A conversation in the shared pool, as the previous launch (on login A) left it. */
async function seed(records: readonly unknown[]): Promise<void> {
  const harness = build();
  await harness.prepareHome(spec());
  await mkdir(join(fyHome, 'state/claude-code/history-pool/projects', spelled(FOLDER)), { recursive: true });
  await writeFile(poolFile(SOURCE), `${records.map(r => JSON.stringify(r)).join('\n')}\n`);
}
const owned = [owner(A), turn(1, 'user'), turn(1, 'assistant'), owner(A), turn(2, 'user'), turn(2, 'assistant')];

const recordsOf = async (path: string) =>
  (await readFile(path, 'utf8'))
    .split('\n')
    .filter(line => line !== '')
    .map(line => JSON.parse(line) as Record<string, unknown>);

/** Claude Code's own screen, as measured: some owner record of the resumed conversation is not the signed-in account. */
async function screenAppears(id: string, signedIn: typeof A): Promise<boolean> {
  const owners = (await recordsOf(poolFile(id))).filter(record => record.type === 'session-owner');
  return owners.some(
    record => record.accountUuid !== signedIn.accountUuid || record.organizationUuid !== signedIn.organizationUuid,
  );
}

const launched: { command?: readonly string[] } = {};
const runner = (): Runner =>
  ({
    key: 'tmux',
    start: async (run: { command: readonly string[] }) => {
      launched.command = run.command;
      return ok({ handle: '%7', startedAt: '2026-11-01T10:00:00.000Z' });
    },
    stop: async () => {},
  }) as unknown as Runner;
const resumedId = () => launched.command?.[launched.command.indexOf('--resume') + 1];

beforeEach(() => {
  launched.command = undefined;
});

const POOL_FOLDER = () => join(fyHome, 'state/claude-code/history-pool/projects', spelled(FOLDER));
const helperDir = (id: string) => join(POOL_FOLDER(), id, 'subagents');
const HELPER = (agent: string, conversation = SOURCE, depth = 1) => ({
  type: 'user',
  uuid: `h-${agent}`,
  sessionId: conversation,
  agentId: agent,
  isSidechain: true,
  message: { role: 'user', content: `job of ${agent}` },
  depth,
});
const META = (agent: string, extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ agentType: 'general-purpose', description: `helper ${agent}`, toolUseId: `toolu_${agent}`, spawnDepth: 1, ...extra })}\n`;
/** A helper's transcript and its meta file in the source conversation's \`subagents\` folder. */
async function seedHelper(agent: string, extra: Record<string, unknown> = {}, depth = 1): Promise<void> {
  await mkdir(helperDir(SOURCE), { recursive: true });
  await writeFile(
    join(helperDir(SOURCE), `agent-${agent}.jsonl`),
    `${[HELPER(agent, SOURCE, depth), { ...HELPER(agent, SOURCE, depth), uuid: `h2-${agent}`, type: 'assistant' }].map(r => JSON.stringify(r)).join('\n')}\n`,
  );
  await writeFile(join(helperDir(SOURCE), `agent-${agent}.meta.json`), META(agent, extra));
}
/** Every path under the project folder, relative, sorted: what a judged move must leave exactly as it was. */
const tree = async (): Promise<readonly string[]> => (await readdir(POOL_FOLDER(), { recursive: true })).sort();
/** The records of a background helper's launch in the main conversation, and its finished notice. */
const launchOf = (agent: string) => ({
  ...turn(3, 'user'),
  uuid: `l-${agent}`,
  toolUseResult: { isAsync: true, status: 'async_launched', agentId: agent },
});
const finishedOf = (agent: string) => ({
  ...turn(4, 'user'),
  uuid: `f-${agent}`,
  message: {
    role: 'user',
    content: `<task-notification>\n<task-id>${agent}</task-id>\n<status>completed</status>\n</task-notification>`,
  },
});
const snapshot = async (): Promise<Record<string, string>> => {
  const out: Record<string, string> = {};
  for (const path of await tree()) {
    const full = join(POOL_FOLDER(), path);
    if ((await stat(full)).isFile()) out[path] = (await readFile(full)).toString('base64');
  }
  return out;
};
const moved = async (harness = build()) =>
  await harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE);

describe('a conversation that ran helpers moves with their transcripts', () => {
  test('one finished background helper: its two files stand under the new id, renamed; the source tree is byte-for-byte as it was', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    const before = await snapshot();

    const started = await moved();

    expect(started.ok && started.value.harnessConversation).toBe(NEW_ID);
    const copied = await recordsOf(join(helperDir(NEW_ID), 'agent-a1.jsonl'));
    expect(copied.map(record => record.uuid)).toEqual(['h-a1', 'h2-a1']);
    expect(copied.every(record => record.sessionId === NEW_ID && record.agentId === 'a1')).toBe(true);
    expect(await readFile(join(helperDir(NEW_ID), 'agent-a1.meta.json'), 'utf8')).toBe(META('a1'));
    const after = await snapshot();
    for (const [path, bytes] of Object.entries(before)) expect(after[path]).toBe(bytes);
    expect(
      Object.keys(after)
        .filter(path => !(path in before))
        .sort(),
    ).toEqual([`${NEW_ID}.jsonl`, `${NEW_ID}/subagents/agent-a1.jsonl`, `${NEW_ID}/subagents/agent-a1.meta.json`]);
    expect(await screenAppears(NEW_ID, B)).toBe(false);
  });

  test('two helpers, a helper of a helper (spawn depth two, flat in the same folder) and a foreground helper all move', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1'), launchOf('a2'), finishedOf('a2')]);
    await seedHelper('a1');
    await seedHelper('a2');
    await seedHelper('leaf-1', { parentAgentId: 'a1', spawnDepth: 2, requestShape: 'foreground' }, 2);

    await moved();

    expect((await readdir(helperDir(NEW_ID))).sort()).toEqual(
      ['a1', 'a2', 'leaf-1'].flatMap(id => [`agent-${id}.jsonl`, `agent-${id}.meta.json`]),
    );
    expect(await readFile(join(helperDir(NEW_ID), 'agent-leaf-1.meta.json'), 'utf8')).toBe(
      META('leaf-1', { parentAgentId: 'a1', spawnDepth: 2, requestShape: 'foreground' }),
    );
  });

  test('a second resume on the same login finds the owner matching and copies nothing', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    const harness = build();
    await moved(harness);
    const files = await tree();

    await harness.resume(spec({ account: B }), runner(), { names: [] } as never, NEW_ID);

    expect(resumedId()).toBe(NEW_ID);
    expect(await tree()).toEqual(files);
  });

  test('a helper whose file is MISSING (tidied away) does not refuse: what is there is copied, the main conversation goes on', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1'), launchOf('a2'), finishedOf('a2')]);
    await seedHelper('a2');

    const started = await moved();

    expect(started.ok).toBe(true);
    expect((await readdir(helperDir(NEW_ID))).sort()).toEqual(['agent-a2.jsonl', 'agent-a2.meta.json']);
  });

  test('a helper named in the conversation with no subagents folder at all moves with nothing carried', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);

    await moved();

    expect(await tree()).toEqual([`${NEW_ID}.jsonl`, `${SOURCE}.jsonl`].sort());
  });

  test('a model-calls folder, other names and folders beside subagents/ are left where they are and are not copied', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    await mkdir(join(helperDir(SOURCE), 'model-calls'), { recursive: true });
    await writeFile(join(helperDir(SOURCE), 'model-calls', 'call-1.json'), '{}\n');
    await writeFile(join(helperDir(SOURCE), 'notes.txt'), 'x');
    await writeFile(join(helperDir(SOURCE), 'agent-bad name.jsonl'), 'x');
    await mkdir(join(POOL_FOLDER(), SOURCE, 'tool-results'), { recursive: true });
    await writeFile(join(POOL_FOLDER(), SOURCE, 'tool-results', 'big.txt'), 'x');
    await writeFile(join(POOL_FOLDER(), SOURCE, 'custom-title.json'), '{}\n');

    await moved();

    expect((await readdir(helperDir(NEW_ID))).sort()).toEqual(['agent-a1.jsonl', 'agent-a1.meta.json']);
    expect((await readdir(join(POOL_FOLDER(), NEW_ID))).sort()).toEqual(['subagents']);
    expect(await readFile(join(helperDir(SOURCE), 'model-calls', 'call-1.json'), 'utf8')).toBe('{}\n');
  });

  test('a conversation whose helpers ran in the foreground (no background launch) moves', async () => {
    await seed([...owned, { ...turn(3, 'user'), toolUseResult: { agentId: 'f1', status: 'completed' } }]);
    await seedHelper('f1');

    const started = await moved();

    expect(started.ok).toBe(true);
    expect(await readdir(helperDir(NEW_ID))).toContain('agent-f1.jsonl');
  });
});

describe('what is refused, before anything is written and before a pane is stopped', () => {
  const refusedWith = async (pattern: RegExp, before: readonly string[]): Promise<void> => {
    const harness = build();
    const sentence = await harness.resumeRefusal?.(spec({ account: B }), SOURCE);
    expect(sentence).toMatch(pattern);
    await expect(harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE)).rejects.toThrow(
      sentence as string,
    );
    expect(launched.command).toBeUndefined();
    expect(await tree()).toEqual(before);
  };

  test('a helper that may still run (launched in the background, no finished notice): refused, with how many', async () => {
    await seed([...owned, launchOf('a1'), launchOf('a2'), finishedOf('a2')]);
    await seedHelper('a1');
    await seedHelper('a2');
    await refusedWith(/1 helper that may still be running/u, await tree());

    await seed([...owned, launchOf('a1'), launchOf('a2')]);
    expect(await build().resumeRefusal?.(spec({ account: B }), SOURCE)).toMatch(/2 helpers that may still be running/u);
  });

  test('a FINISHED helper spoken to again (the same id runs a second time) is refused until its second notice, then it moves', async () => {
    const again = { ...turn(5, 'user'), uuid: 'r-a1', toolUseResult: { resumedAgentId: 'a1' } };
    await seed([...owned, launchOf('a1'), finishedOf('a1'), again]);
    await seedHelper('a1');
    await refusedWith(/1 helper that may still be running/u, await tree());

    await seed([...owned, launchOf('a1'), finishedOf('a1'), again, { ...finishedOf('a1'), uuid: 'f2-a1' }]);
    expect(await build().resumeRefusal?.(spec({ account: B }), SOURCE)).toBeUndefined();
  });

  test('a helper started by a helper (its start in the helper file, its notice LATER in the main conversation) is finished: the chat moves', async () => {
    const stamped = <T extends object>(time: string, record: T) => ({ ...record, timestamp: time });
    await seed([
      ...owned,
      stamped('2026-11-01T10:00:00.000Z', launchOf('a1')),
      stamped('2026-11-01T10:09:00.000Z', finishedOf('a1')),
      stamped('2026-11-01T10:09:30.000Z', finishedOf('deep-1')),
    ]);
    await seedHelper('a1');
    await appendFile(
      join(helperDir(SOURCE), 'agent-a1.jsonl'),
      `${JSON.stringify(stamped('2026-11-01T10:05:00.000Z', launchOf('deep-1')))}\n`,
    );

    expect(await build().resumeRefusal?.(spec({ account: B }), SOURCE)).toBeUndefined();
  });

  test('a helper spoken to again in the main conversation, its FIRST notice in a helper file, runs: the chat is refused', async () => {
    const stamped = <T extends object>(time: string, record: T) => ({ ...record, timestamp: time });
    await seed([
      ...owned,
      stamped('2026-11-01T10:00:00.000Z', launchOf('a1')),
      stamped('2026-11-01T10:10:00.000Z', {
        ...turn(5, 'user'),
        uuid: 'r-a1',
        toolUseResult: { resumedAgentId: 'a1' },
      }),
    ]);
    await seedHelper('a1');
    await appendFile(
      join(helperDir(SOURCE), 'agent-a1.jsonl'),
      `${JSON.stringify(stamped('2026-11-01T10:05:00.000Z', finishedOf('a1')))}\n`,
    );
    await refusedWith(/1 helper that may still be running/u, await tree());
  });

  test('a helper launched by a helper that never reported finished is found in the helper file too', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    await appendFile(join(helperDir(SOURCE), 'agent-a1.jsonl'), `${JSON.stringify(launchOf('deep-1'))}\n`);
    await refusedWith(/1 helper that may still be running/u, await tree());
  });

  test('a link under a helper name, a link as the subagents folder and a hard-linked file are each refused', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    await writeFile(join(fixture, 'outside.jsonl'), '{}\n');
    await symlink(join(fixture, 'outside.jsonl'), join(helperDir(SOURCE), 'agent-evil.jsonl'));
    await refusedWith(/link or a file of an odd kind/u, await tree());
    await rm(join(helperDir(SOURCE), 'agent-evil.jsonl'));

    await link(join(helperDir(SOURCE), 'agent-a1.jsonl'), join(fixture, 'second-name.jsonl'));
    await refusedWith(/link or a file of an odd kind/u, await tree());
    await rm(join(fixture, 'second-name.jsonl'));

    await rename(helperDir(SOURCE), join(fixture, 'real-subagents'));
    await symlink(join(fixture, 'real-subagents'), helperDir(SOURCE));
    await refusedWith(/link or a file of an odd kind/u, await tree());
  });

  test('a directory under a helper name is refused; a directory under another name is only left', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    await mkdir(join(helperDir(SOURCE), 'agent-dir.jsonl'));
    await refusedWith(/link or a file of an odd kind/u, await tree());
  });

  test('more helper files than Claude Code writes is refused', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await mkdir(helperDir(SOURCE), { recursive: true });
    for (let n = 0; n <= 2000; n += 1)
      await writeFile(join(helperDir(SOURCE), `agent-m${String(n)}.meta.json`), '{}\n');
    await refusedWith(/more helper files than Claude Code writes/u, await tree());
  });

  test('a helper file that pushes the whole copy past 256 MB is refused as too large', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    await truncate(join(helperDir(SOURCE), 'agent-a1.jsonl'), 257 * 1024 * 1024);
    await refusedWith(/too large to copy/u, await tree());
  });
});

describe('a file that changes, vanishes or lies while it is read, and a copy that fails half way', () => {
  const planted =
    (fault: 'vanish' | 'moved' | 'short' | 'big' | 'throws') =>
    (pool: RootHandle): RootHandle => ({
      ...pool,
      openBytes: async path => {
        if (!String(path).includes('agent-a1.jsonl')) return await pool.openBytes?.(path);
        if (fault === 'vanish') return undefined;
        if (fault === 'throws') throw new Error('gone');
        const opened = await pool.openBytes?.(path);
        if (opened === undefined) return undefined;
        return {
          ...opened,
          ...(fault === 'moved' ? { stillNames: async () => false } : {}),
          ...(fault === 'short' ? { read: async () => new Uint8Array(0) } : {}),
          ...(fault === 'big' ? { stat: async () => ({ size: 300 * 1024 * 1024, mtimeMs: 0 }) } : {}),
        };
      },
    });

  for (const fault of ['vanish', 'moved', 'big', 'throws'] as const)
    test(`a helper file that ${fault === 'vanish' ? 'vanishes' : fault === 'moved' ? 'is replaced' : fault === 'big' ? 'grows past the copy' : 'cannot be opened'} while it is read: refused, nothing written`, async () => {
      await seed([...owned, launchOf('a1'), finishedOf('a1')]);
      await seedHelper('a1');
      const before = await tree();
      const harness = build(undefined, planted(fault));

      const sentence = await harness.resumeRefusal?.(spec({ account: B }), SOURCE);

      expect(sentence).toMatch(
        fault === 'big' ? /changed or could not be read|too large/u : /changed or could not be read/u,
      );
      expect(await tree()).toEqual(before);
    });

  test('a helper file that got SHORTER while it was read (fewer bytes came than its size said) is refused as changed, nothing written', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    const before = await tree();
    const harness = build(undefined, planted('short'));

    const sentence = await harness.resumeRefusal?.(spec({ account: B }), SOURCE);

    expect(sentence).toMatch(/changed or could not be read while it was being copied/u);
    expect(await tree()).toEqual(before);
  });

  test('a main copy that cannot be written takes the helpers back: no stray files, no half conversation', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    await writeFile(join(POOL_FOLDER(), `${NEW_ID}.jsonl.part`), 'taken');
    const harness = build();

    await expect(moved(harness)).rejects.toThrow();

    const names = await tree();
    expect(names).not.toContain(`${NEW_ID}.jsonl`);
    expect(names.filter(name => name.startsWith(`${NEW_ID}/subagents/agent-`))).toEqual([]);
    expect(launched.command).toBeUndefined();
  });

  test('a helper file that cannot be written stops before the main copy gets its name', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    await mkdir(helperDir(NEW_ID), { recursive: true });
    await writeFile(join(helperDir(NEW_ID), 'agent-a1.meta.json.part'), 'taken');

    await expect(moved()).rejects.toThrow();

    expect(await tree()).not.toContain(`${NEW_ID}.jsonl`);
  });

  test('a helper file that cannot be put under its name is taken back, and the main copy is never made', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    await mkdir(join(helperDir(NEW_ID), 'agent-a1.meta.json'), { recursive: true });

    await expect(moved()).rejects.toThrow();

    expect(await tree()).not.toContain(`${NEW_ID}.jsonl`);
    expect(await tree()).not.toContain(`${NEW_ID}/subagents/agent-a1.meta.json.part`);
  });
});

/** The history pool handle with some members replaced (a fault planted at one step of the copy). */
const wrapWith =
  (make: (pool: RootHandle) => Partial<RootHandle>) =>
  (pool: RootHandle): RootHandle => ({ ...pool, ...make(pool) });
const isNewMain = (path: unknown): boolean => String(path).endsWith(`/${NEW_ID}.jsonl`);

describe('the copy stops, and takes back what it made, at each step that can fail', () => {
  test('a fresh conversation id that is not one plain name refuses before anything is written', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    const before = await tree();

    await expect(moved(build(undefined, undefined, 'not a plain id!'))).rejects.toThrow(/fresh conversation id/u);

    expect(await tree()).toEqual(before);
  });

  test('a main copy whose name Claude would not find is taken back with its helpers', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    const before = await tree();
    const hidden = wrapWith(pool => ({
      lstat: async path => (String(path).includes(NEW_ID) ? undefined : await pool.lstat(path)),
      entries: async (path, options) =>
        (await pool.entries(path, options)).filter(entry => !entry.name.includes(NEW_ID)),
    }));

    await expect(moved(build(undefined, hidden))).rejects.toThrow(/would not find it, so it was taken out again/u);

    expect((await tree()).filter(name => name.includes('agent-') && name.startsWith(NEW_ID))).toEqual([]);
    expect(await tree()).not.toContain(`${NEW_ID}.jsonl`);
    expect((await tree()).filter(name => !before.includes(name)).every(name => !name.endsWith('.jsonl'))).toBe(true);
  });

  test('a main copy that cannot be put under its name is taken back with its helpers', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    const failing = wrapWith(pool => ({
      rename: async (from, to) => {
        if (isNewMain(to)) throw new Error('no rename');
        await pool.rename(from, to);
      },
    }));

    await expect(moved(build(undefined, failing))).rejects.toThrow(/no rename/u);

    const names = await tree();
    expect(names).not.toContain(`${NEW_ID}.jsonl`);
    expect(names).not.toContain(`${NEW_ID}.jsonl.part`);
    expect(names.filter(name => name.startsWith(`${NEW_ID}/subagents/agent-`))).toEqual([]);
  });

  test('a copy outside the folders Ferretry may use (the main name, then the helpers folder) is refused', async () => {
    await seed([...owned, launchOf('a1'), finishedOf('a1')]);
    await seedHelper('a1');
    const refused = { ok: false as const, error: 'outside' as const };
    const mainOutside = wrapWith(pool => ({
      resolve: path => (isNewMain(`/${path}`) ? (refused as never) : pool.resolve(path)),
    }));
    const helpersOutside = wrapWith(pool => ({
      resolve: path => (String(path).endsWith(`${NEW_ID}/subagents`) ? (refused as never) : pool.resolve(path)),
    }));

    const oneHelperOutside = wrapWith(pool => ({
      resolve: path =>
        String(path).includes(`${NEW_ID}/subagents/agent-a1.jsonl`) ? (refused as never) : pool.resolve(path),
    }));

    await expect(moved(build(undefined, mainOutside))).rejects.toThrow(/outside the folders Ferretry may use/u);
    await expect(moved(build(undefined, helpersOutside))).rejects.toThrow(/helpers would be outside/u);
    await expect(moved(build(undefined, oneHelperOutside))).rejects.toThrow(/helpers would be outside/u);
  });

  test('a line that is not JSON is kept as it is in the copy', async () => {
    await seed(owned);
    await appendFile(poolFile(SOURCE), '{this line is not json\n');

    await moved();

    expect(await readFile(poolFile(NEW_ID), 'utf8')).toContain('{this line is not json\n');
  });

  test('a conversation whose copy would pass 256 MB only by the longer owner ids is refused as too large, nothing written', async () => {
    const MAX = 256 * 1024 * 1024;
    const head = `${JSON.stringify({ type: 'session-owner', accountUuid: 'a', organizationUuid: 'o', sessionId: SOURCE })}\n`;
    const pad = (bytes: number): string => {
      const open = `{"type":"user","sessionId":"${SOURCE}","pad":"`;
      return `${open}${'x'.repeat(bytes - open.length - 3)}"}\n`;
    };
    await seed([]);
    const lines = [head];
    let left = MAX - head.length;
    while (left > 1024 * 1024) {
      lines.push(pad(1024 * 1024));
      left -= 1024 * 1024;
    }
    lines.push(pad(left));
    await writeFile(poolFile(SOURCE), lines.join(''));
    expect((await stat(poolFile(SOURCE))).size).toBe(MAX);
    const before = await tree();

    await expect(moved()).rejects.toThrow(/too large to copy/u);

    expect(await tree()).toEqual(before);
  });
});
