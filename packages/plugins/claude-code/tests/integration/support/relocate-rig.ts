/**
 * The two-machine rig the Claude Code relocation tests share (integration: pack and unpack; realworld: the installed
 * `claude` resuming what was unpacked). REAL kernel roots over temp folders and SYNTHETIC transcripts only.
 */
import { afterEach, beforeEach } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { nodeFs } from '../../../../../core/kernel/host/adapters/node-fs.ts';
import { ensureInternalRootBases, rootsPortFor } from '../../../../../core/kernel/host/roots.ts';
import {
  CLAUDE_CODE_AGENT_HOMES,
  CLAUDE_CODE_HISTORY_ENTRIES,
  CLAUDE_CODE_HISTORY_POOL,
  CLAUDE_CODE_LAUNCH_SETTINGS,
} from '../../../contract/index.ts';
import { ClaudeHarness } from '../../../daemon/adapters/claude-harness.ts';
import { PaneDirectory } from '../../../daemon/adapters/tmux-pane.ts';

export const OLD_ID = '0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21';
export const NEW_ID = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
export const A_FOLDER = '/srv/machine-a/work/app-wt';
const POOL = { state: CLAUDE_CODE_HISTORY_POOL.name, entries: CLAUDE_CODE_HISTORY_ENTRIES };
export const spelled = (folder: string) => folder.replaceAll(/[^a-zA-Z0-9]/gu, '-');

/** The fixture folder of the running test and the Claude Code version the probe answers; reset before each test. */
export const rig = { fixture: '', version: '2.1.327' };

/** One machine: its own FY_HOME and its own harness over it. */
export interface Machine {
  readonly fyHome: string;
  readonly harness: ClaudeHarness;
  readonly homeOf: (ferret: string) => string;
  readonly pool: (...parts: string[]) => string;
}

export async function machine(name: string, hostRun?: (program: string) => Promise<never>): Promise<Machine> {
  const fyHome = join(rig.fixture, name, 'fy-home');
  await mkdir(join(fyHome, 'state/claude-code/agent-homes'), { recursive: true });
  for (const folder of ['', 'state', 'state/claude-code', 'state/claude-code/agent-homes'])
    await chmod(join(fyHome, folder), 0o700);
  const stores = { historyPool: POOL, stateFiles: [CLAUDE_CODE_AGENT_HOMES, CLAUDE_CODE_HISTORY_POOL] };
  await ensureInternalRootBases(
    nodeFs(() => crypto.randomUUID()),
    { home: fyHome, plugin: 'claude-code' },
    ['agent-homes', 'harness-history'],
    stores,
  );
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: fyHome, plugin: 'claude-code', worktrees: join(rig.fixture, name, 'worktrees') },
    ['agent-homes', 'harness-history'],
    () => undefined,
    stores,
  );
  const harness = new ClaudeHarness({
    selected: async () => ({ settings: { has: () => true }, hooks: { has: () => true } }) as never,
    roots,
    config: {
      fileState: () => ({ state: 'valid', inEffect: true, sentences: [] }),
      file: () => ({ searchPaths: [], permissionMode: 'auto' }),
      collection: () => new Map(),
    } as never,
    state: new MemoryStateFolder().port([CLAUDE_CODE_LAUNCH_SETTINGS]),
    // `readlink -f` is the one program the move asks of the host, and it is the real one: the link check is a real question.
    spawn: {
      run: async (program: string, args: readonly string[]) => {
        if (hostRun !== undefined) return await hostRun(program);
        const done = program === 'readlink' ? Bun.spawnSync(['readlink', ...args]) : undefined;
        return { exitCode: done?.exitCode ?? 0, signal: null, stdout: done?.stdout.toString() ?? '', stderr: '' };
      },
    } as never,
    clock: { sleep: async () => {}, after: () => () => {}, nowMs: () => Date.now() } as never,
    redaction: { read: async (fn: (scope: unknown) => unknown) => await fn({ text: (s: string) => s }) } as never,
    location: { locate: async () => ({ outcome: 'located', path: '/synthetic/claude' }) } as never,
    probe: { version: async () => ({ state: 'ok', version: rig.version }) } as never,
    update: {} as never,
    panes: new PaneDirectory(),
    permission: {} as never,
    dialog: {} as never,
    newConversationId: () => NEW_ID,
    historyHome: async () => join(rig.fixture, name, 'owner/.claude'),
  });
  return {
    fyHome,
    harness,
    homeOf: ferret => join(fyHome, 'state/claude-code/agent-homes', ferret),
    pool: (...parts) => join(fyHome, 'state/claude-code/history-pool', ...parts),
  };
}

export const spec = (m: Machine, ferret: string, folder: string, conversation?: string): LaunchSpec =>
  ({
    ferret: ferret as FerretId,
    name: ferret,
    role: 'lead',
    harness: 'claude-code',
    folder,
    home: m.homeOf(ferret),
    instructions: [],
    parts: [],
    ...(conversation === undefined ? {} : { harnessConversation: conversation }),
  }) as unknown as LaunchSpec;

const at = (n: number) => `2026-11-01T10:${String(n).padStart(2, '0')}:00.000Z`;
/** A chained, three-turn conversation as Claude Code writes one: every record names its folder, its id and its parent. */
export function conversation(folder: string, id: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  let parent: string | null = null;
  const push = (record: Record<string, unknown>): void => {
    const uuid = `00000000-0000-4000-8000-${String(records.length).padStart(12, '0')}`;
    records.push({
      parentUuid: parent,
      isSidechain: false,
      userType: 'external',
      cwd: folder,
      sessionId: id,
      version: '2.1.327',
      uuid,
      timestamp: at(records.length),
      ...record,
    });
    parent = uuid;
  };
  push({
    type: 'system',
    subtype: 'worktree-state',
    worktreeSession: { originalCwd: folder, worktreePath: folder, sessionId: id },
  });
  for (const n of [1, 2, 3]) {
    push({ type: 'user', message: { role: 'user', content: `question ${n}` } });
    push({
      type: 'assistant',
      requestId: `req_${n}`,
      message: {
        id: `msg_${n}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-stub',
        content: [{ type: 'text', text: `answer ${n}` }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    });
  }
  // A folder inside the work tree, and one outside it: the first moves with the tree, the second is somewhere else.
  push({ type: 'user', cwd: `${folder}/packages/x`, message: { role: 'user', content: 'question 4' } });
  push({ type: 'user', cwd: '/tmp/elsewhere', message: { role: 'user', content: 'question 5' } });
  return records;
}
export const jsonl = (records: readonly unknown[]) => `${records.map(r => JSON.stringify(r)).join('\n')}\n`;

/** A ferret on machine A with its conversation in A's pool, as a started one has. */
export async function seedSource(a: Machine, records = conversation(A_FOLDER, OLD_ID)): Promise<void> {
  await a.harness.prepareHome(spec(a, 'src', A_FOLDER));
  await writeFile(join(a.homeOf('src'), 'conversation.json'), JSON.stringify({ format: 1, id: OLD_ID, cwd: A_FOLDER }));
  await mkdir(a.pool(`projects/${spelled(A_FOLDER)}`), { recursive: true });
  await writeFile(a.pool(`projects/${spelled(A_FOLDER)}/${OLD_ID}.jsonl`), jsonl(records));
}

export const poolFiles = async (m: Machine) =>
  (await readdir(m.pool('projects'), { recursive: true }).catch(() => [] as string[]))
    .filter(name => name.endsWith('.jsonl'))
    .sort();
export const exists = (path: string) =>
  readdir(path).then(
    () => true,
    () => false,
  );

/** Gives every test of the calling file a fresh fixture folder and the measured Claude Code version. */
export function freshFixtureEachTest(): void {
  beforeEach(async () => {
    rig.fixture = await mkdtemp(join(tmpdir(), 'claude-relocate-'));
    rig.version = '2.1.327';
  });
  afterEach(async () => {
    await rm(rig.fixture, { recursive: true, force: true });
  });
}
