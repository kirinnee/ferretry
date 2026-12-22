/**
 * CLAUDE SWITCHES CONVERSATION BY ITSELF, inside a running ferret: at its screen "This session belongs to another account" >
 * Copy and continue it writes a NEW transcript and goes on in it. Every carried record names the old conversation
 * (`forkedFrom.sessionId`: measured on four real copies, Claude Code 2.1.353, 2026-12-22). `/clear` starts a new one the same way, with
 * no such mark. Ferretry must read the conversation the ferret is really in, or a delivered message never counts as read and
 * is typed again. Synthetic transcripts only.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchSpec, Runner } from '@ferretry/core-ferrets/contract';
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
import { CLAUDE_SIGNAL_HOOKS } from '../../daemon/lib/harness/signal-hook.ts';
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

describe('Claude switches conversation inside a running ferret', () => {
  const said = async (harness: ClaudeHarness) =>
    (await harness.transcript.read('mover' as FerretId)).map(entry => entry.id);

  test('the screen can still appear in 5.0: same login, its account changed and cannot be read', async () => {
    await seed(owned);
    const harness = build(new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]));
    await harness.resume(spec({ login: 'main', account: A }), runner(), { names: [] } as never, SOURCE);
    await harness.resume(spec({ login: 'main' }), runner(), { names: [] } as never, SOURCE);
    expect(resumedId()).toBe(SOURCE);
    expect(await screenAppears(resumedId() ?? '', B)).toBe(true);
  });

  test('RED: after Copy and continue, a message in the new conversation is read', async () => {
    await seed(owned);
    const harness = build();
    await harness.resume(spec(), runner(), { names: [] } as never, SOURCE).catch(() => undefined);
    await harness.resume(spec({ account: A }), runner(), { names: [] } as never, SOURCE);
    const carried = owned.map(record => ({
      ...record,
      sessionId: NEW_ID,
      ...('uuid' in record ? { forkedFrom: { sessionId: SOURCE, messageUuid: record.uuid } } : {}),
    }));
    const sent = { ...turn(3, 'user'), sessionId: NEW_ID };
    await writeFile(poolFile(NEW_ID), `${[...carried, sent].map(r => JSON.stringify(r)).join('\n')}\n`);
    await Bun.sleep(2_100); // past BINDING_MS: the reader has looked at the home's record again
    expect(await said(harness)).toContain('user3');
  });

  test("RED: Claude's hooks tell the daemon which conversation it is in", () => {
    const start = CLAUDE_SIGNAL_HOOKS.SessionStart as readonly { readonly matcher?: string }[];
    expect(start.some(group => group.matcher !== 'compact')).toBe(true);
    expect(JSON.stringify(CLAUDE_SIGNAL_HOOKS)).toContain('session_id');
  });
});
