/**
 * Moving a Claude ferret onto ANOTHER Claude login: Claude Code stops a conversation another account owns at "This session
 * belongs to another account". The conversation names its owner in `session-owner` records, so the relaunch resumes a COPY
 * whose owner records name the target login's account, and the source file is never written. REAL kernel roots over a temp
 * folder and SYNTHETIC transcripts only (never a real `~/.claude`, never a token).
 *
 * The stand-in screen is Claude's own check as measured: the conversation a launch resumes has a `session-owner` record
 * naming an account other than the signed-in one.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LaunchRefusal, type LaunchSpec, type Runner } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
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

function build(state = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS])) {
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: fyHome, plugin: 'claude-code', worktrees: join(fixture, 'worktrees') },
    ['agent-homes', 'harness-history'],
    () => undefined,
    { historyPool: POOL, stateFiles: [CLAUDE_CODE_AGENT_HOMES, CLAUDE_CODE_HISTORY_POOL] },
  );
  return new ClaudeHarness({
    selected: async () => ({ settings: { has: () => true }, hooks: { has: () => true } }) as never,
    roots,
    config: {
      fileState: () => ({ state: 'valid', inEffect: true, sentences: [] }),
      file: () => ({ searchPaths: [], permissionMode: 'auto' }),
      collection: () => new Map(),
    } as never,
    state,
    spawn: {
      run: async (_program: string, args: readonly string[]) => {
        typed.push([...args]);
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
    newConversationId: () => NEW_ID,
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
const typed: string[][] = [];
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
  typed.length = 0;
});

describe('moving a Claude ferret onto another Claude login', () => {
  test('without the move the stand-in screen appears: the source is owned by login A', async () => {
    await seed(owned);
    expect(await screenAppears(SOURCE, B)).toBe(true);
    expect(await screenAppears(SOURCE, A)).toBe(false);
  });

  test('the relaunch resumes a COPY owned by the target login: no screen, source byte-for-byte untouched', async () => {
    await seed(owned);
    const before = { bytes: await readFile(poolFile(SOURCE)), stat: await stat(poolFile(SOURCE)) };
    const harness = build();
    const started = await harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE);
    expect(started.ok && started.value.harnessConversation).toBe(NEW_ID);
    expect(resumedId()).toBe(NEW_ID);
    expect(await screenAppears(resumedId() ?? '', B)).toBe(false);
    const copy = await recordsOf(poolFile(NEW_ID));
    expect(copy.map(record => record.uuid)).toEqual(owned.map(record => (record as { uuid?: string }).uuid));
    expect(copy.filter(record => record.type === 'session-owner')).toEqual([owner(B, NEW_ID), owner(B, NEW_ID)]);
    expect(copy.every(record => record.sessionId === NEW_ID)).toBe(true);
    expect(await readFile(poolFile(SOURCE))).toEqual(before.bytes);
    const after = await stat(poolFile(SOURCE));
    expect([after.mtimeMs, after.ino]).toEqual([before.stat.mtimeMs, before.stat.ino]);
    expect(await harness.hasConversation(spec({ account: B }), NEW_ID)).toBe(true);
  });

  test('the same account changes nothing: the source is resumed, no copy is made', async () => {
    await seed(owned);
    const harness = build();
    const started = await harness.resume(spec({ account: A }), runner(), { names: [] } as never, SOURCE);
    expect(started.ok && started.value.harnessConversation).toBe(SOURCE);
    expect(resumedId()).toBe(SOURCE);
    expect(await readdir(join(fyHome, 'state/claude-code/history-pool/projects', spelled(FOLDER)))).toEqual([
      `${SOURCE}.jsonl`,
    ]);
  });

  test('a conversation with no owner record, or a launch with no account to compare, changes nothing', async () => {
    await seed([turn(1, 'user'), turn(1, 'assistant')]);
    const harness = build();
    await harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE);
    expect(resumedId()).toBe(SOURCE);
    await harness.resume(spec(), runner(), { names: [] } as never, SOURCE);
    expect(resumedId()).toBe(SOURCE);
  });

  test('a conversation that is not in the pool: with no account to compare it is left to Claude, with one the miss is said', async () => {
    const harness = build();
    await harness.prepareHome(spec());
    await harness.resume(spec(), runner(), { names: [] } as never, SOURCE);
    expect(resumedId()).toBe(SOURCE);
    launched.command = undefined;
    await expect(harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE)).rejects.toThrow(
      /could not be found/u,
    );
    expect(launched.command).toBeUndefined();
  });

  test('a target whose account ids cannot be read refuses with one plain sentence and starts nothing', async () => {
    await seed(owned);
    const harness = build();
    // No account on the spec and owner records in the conversation: that is the unreadable-target case.
    await expect(harness.resume(spec(), runner(), { names: [] } as never, SOURCE)).rejects.toBeInstanceOf(
      LaunchRefusal,
    );
    await expect(harness.resume(spec(), runner(), { names: [] } as never, SOURCE)).rejects.toThrow(
      /start a new conversation on this login/u,
    );
    expect(launched.command).toBeUndefined();
    expect(await readdir(join(fyHome, 'state/claude-code/history-pool/projects', spelled(FOLDER)))).toEqual([
      `${SOURCE}.jsonl`,
    ]);
  });

  test('a restart on the runtime the last launch ran on changes no account, so an unreadable account refuses nothing', async () => {
    await seed(owned);
    const state = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]);
    const harness = build(state);
    await harness.resume(spec({ runtime: 'work', account: A }), runner(), { names: [] } as never, SOURCE);
    await harness.resume(spec({ runtime: 'work' }), runner(), { names: [] } as never, SOURCE);
    expect(resumedId()).toBe(SOURCE);
    // Another runtime with no readable account is a move onto an unknown login: refused.
    await expect(harness.resume(spec({ runtime: 'other' }), runner(), { names: [] } as never, SOURCE)).rejects.toThrow(
      /belongs to a Claude account/u,
    );
  });

  test('a second resume of the copy changes nothing, and the transcript read follows the copy', async () => {
    await seed(owned);
    const harness = build();
    await harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE);
    expect((await harness.transcript.read('mover' as FerretId)).map(entry => entry.id)).toContain('user1');
    const second = await harness.resume(spec({ account: B }), runner(), { names: [] } as never, NEW_ID);
    expect(second.ok && second.value.harnessConversation).toBe(NEW_ID);
    expect(resumedId()).toBe(NEW_ID);
    expect(await readdir(join(fyHome, 'state/claude-code/history-pool/projects', spelled(FOLDER)))).toEqual(
      [`${NEW_ID}.jsonl`, `${SOURCE}.jsonl`].sort(),
    );
  });

  test('a send right after the move is seen in the copy at once, so it is typed once and never retyped', async () => {
    await seed(owned);
    const harness = build();
    const ferret = 'mover' as FerretId;
    // The ferret was running on the source: its transcript was read there a moment ago (the binding is remembered for 2 s).
    await writeFile(join(homeOf('mover'), 'conversation.json'), JSON.stringify({ format: 1, id: SOURCE, cwd: FOLDER }));
    expect((await harness.transcript.read(ferret)).map(entry => entry.id)).toContain('user1');
    await harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE);
    expect(resumedId()).toBe(NEW_ID);
    // The first send after the move: typed once into the pane...
    const sent = await harness.deliver(ferret, '%7', { id: 'm1', text: 'hello after the move' } as never);
    expect(sent.status).toBe('delivered');
    expect(typed.filter(call => call.includes('-l'))).toHaveLength(1);
    // ...and Claude writes it into the conversation it resumed, the COPY. The confirmation read finds it on that first look.
    await appendFile(
      poolFile(NEW_ID),
      `${JSON.stringify({ type: 'user', uuid: 'after1', sessionId: NEW_ID, timestamp: '2026-11-01T10:05:00.000Z', message: { role: 'user', content: 'hello after the move' } })}\n`,
    );
    expect((await harness.transcript.read(ferret)).map(entry => entry.text)).toContain('hello after the move');
    // A repeat of the same send is not typed again.
    await harness.deliver(ferret, '%7', { id: 'm1', text: 'hello after the move' } as never);
    expect(typed.filter(call => call.includes('-l'))).toHaveLength(1);
  });

  test('a same-account resume of a conversation over the copy cap is resumed as it is: the cap limits only a copy', async () => {
    await seed(owned);
    // 257 MiB: the file is sparse, its first bytes are the real records and the rest is never a record.
    await truncate(poolFile(SOURCE), 257 * 1024 * 1024);
    const harness = build();
    const same = await harness.resume(spec({ account: A }), runner(), { names: [] } as never, SOURCE);
    expect(same.ok && same.value.harnessConversation).toBe(SOURCE);
    expect(resumedId()).toBe(SOURCE);
    // A move needs the copy, so the cap applies there: one plain refusal, nothing written, nothing started.
    launched.command = undefined;
    const refused = harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE);
    await expect(refused).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE)).rejects.toThrow(
      /too large to copy/u,
    );
    expect(launched.command).toBeUndefined();
    expect(await readdir(join(fyHome, 'state/claude-code/history-pool/projects', spelled(FOLDER)))).toEqual([
      `${SOURCE}.jsonl`,
    ]);
  });

  test('a resume on the SAME login as the last launch is never refused for unreadable account metadata, with or without a runtime name', async () => {
    await seed(owned);
    const state = new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]);
    const harness = build(state);
    // The last launch ran on the login `main` with no named runtime; now the same login's account file cannot be read.
    await harness.resume(spec({ login: 'main', account: A }), runner(), { names: [] } as never, SOURCE);
    const again = await harness.resume(spec({ login: 'main' }), runner(), { names: [] } as never, SOURCE);
    expect(again.ok && again.value.harnessConversation).toBe(SOURCE);
    expect(resumedId()).toBe(SOURCE);
    // A DIFFERENT login with unreadable metadata is a move onto an unknown account: still refused.
    await expect(harness.resume(spec({ login: 'other' }), runner(), { names: [] } as never, SOURCE)).rejects.toThrow(
      /belongs to a Claude account/u,
    );
  });

  test('a transcript Claude kept under the PHYSICAL folder spelling is found and copied there, and a missing one is said', async () => {
    await seed(owned);
    // The ferret's folder `/work/app` is a link to `/real/app`: Claude keyed the transcript by the real path.
    const physical = join(fyHome, 'state/claude-code/history-pool/projects', spelled('/real/app'));
    await mkdir(physical, { recursive: true });
    await rename(poolFile(SOURCE), join(physical, `${SOURCE}.jsonl`));
    const before = await readFile(join(physical, `${SOURCE}.jsonl`));
    const harness = build();
    const started = await harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE);
    expect(started.ok && started.value.harnessConversation).toBe(NEW_ID);
    expect(resumedId()).toBe(NEW_ID);
    // The copy sits beside the source, where Claude looks for this folder, and every owner record names the target.
    const copy = await recordsOf(join(physical, `${NEW_ID}.jsonl`));
    expect(copy.filter(record => record.type === 'session-owner')).toEqual([owner(B, NEW_ID), owner(B, NEW_ID)]);
    expect(await readFile(join(physical, `${SOURCE}.jsonl`))).toEqual(before);
    // A conversation found under neither spelling is said, not skipped: Claude would stop at its screen or find nothing.
    launched.command = undefined;
    await expect(
      harness.resume(spec({ account: B }), runner(), { names: [] } as never, '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a'),
    ).rejects.toThrow(/could not be found/u);
    expect(launched.command).toBeUndefined();
  });

  test('a restart after the move resumes the post-move conversation and keeps what was sent after it', async () => {
    await seed(owned);
    const harness = build();
    const ferret = 'mover' as FerretId;
    const moved = await harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE);
    const recorded = moved.ok ? moved.value.harnessConversation : undefined;
    expect(recorded).toBe(NEW_ID);
    await appendFile(
      poolFile(NEW_ID),
      `${JSON.stringify({ type: 'user', uuid: 'after1', sessionId: NEW_ID, timestamp: '2026-11-01T10:05:00.000Z', message: { role: 'user', content: 'sent after the move' } })}\n`,
    );
    // Ferrets records the id Started named, and a restart resumes THAT id: no second copy, the same file, nothing dropped.
    const restarted = await harness.resume(spec({ account: B }), runner(), { names: [] } as never, recorded ?? '');
    expect(restarted.ok && restarted.value.harnessConversation).toBe(NEW_ID);
    expect(resumedId()).toBe(NEW_ID);
    expect((await harness.transcript.read(ferret)).map(entry => entry.text)).toContain('sent after the move');
    expect(await readdir(join(fyHome, 'state/claude-code/history-pool/projects', spelled(FOLDER)))).toEqual(
      [`${NEW_ID}.jsonl`, `${SOURCE}.jsonl`].sort(),
    );
  });

  test('a conversation that ran a subagent is refused rather than copied without its separate transcript', async () => {
    await seed([
      ...owned,
      {
        type: 'assistant',
        uuid: 'a3',
        sessionId: SOURCE,
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: {} }] },
      },
    ]);
    const harness = build();
    await expect(harness.resume(spec({ account: B }), runner(), { names: [] } as never, SOURCE)).rejects.toThrow(
      /subagent/u,
    );
    expect(launched.command).toBeUndefined();
  });
});
