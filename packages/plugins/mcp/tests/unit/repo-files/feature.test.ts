import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diskRoot } from '@ferretry/kernel/testing';
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../../contract/index.ts';
import { repoFilesFeature, type RepoFilesFeatureDeps } from '../../../daemon/features/repo-files/index.ts';
import { McpInventoryRefusal } from '../../../daemon/lib/inventory/service.ts';

/**
 * The wiring of the repository-files approval: what Ferrets says about a ferret becomes the service's facts (its folder, where it
 * stands, how a resume answered), and a boot starts a ferret approved a moment ago by itself. Everything else is the service's own
 * (`service.test.ts`); here only the seams.
 */

const NOW = Date.parse('2026-12-18T00:00:00.000Z');
const KEY = 'claude\ngithub.com/owner/app';
const DIGEST = 'a'.repeat(64);
const HOOK = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo stopped' }] }] } };

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

/** One ferret in a linked worktree (its own folder, and the main checkout beside it), a driven clock and an in-memory state file. */
async function world(over: { answers?: ('refused' | 'failed' | 'started')[]; cause?: string; stopped?: boolean } = {}) {
  const parent = await mkdtemp(join(tmpdir(), 'fy-repo-feature-'));
  parents.push(parent);
  const work = await diskRoot(parent);
  const mainParent = await mkdtemp(join(tmpdir(), 'fy-repo-feature-main-'));
  parents.push(mainParent);
  const main = await diskRoot(mainParent);
  await mkdir(join(work.folder, '.claude'), { recursive: true });
  await writeFile(join(work.folder, '.claude/settings.json'), JSON.stringify(HOOK));

  let state: McpCatalogStateFile = EMPTY_MCP_CATALOG_STATE;
  let now = NOW;
  const logged: string[] = [];
  const closed: string[] = [];
  const resumed: string[] = [];
  const answers = [...(over.answers ?? ['started'])];
  const ferret = {
    id: 'f1',
    harness: 'claude-code',
    folder: work.folder,
    state: over.stopped === false ? 'working' : 'stopped',
    stateAt: '2026-12-17T23:59:00.000Z',
    ...(over.cause === undefined ? {} : { cause: { kind: over.cause } }),
  };
  const git = (args: string): string => {
    if (args.includes('--git-common-dir')) return `${main.folder}/.git`;
    if (args.includes('--show-toplevel')) return work.folder;
    if (args.includes('worktree list')) return `worktree ${work.folder}\0`;
    return '';
  };
  const deps = {
    kernel: {
      roots: { root: (kind: string) => (kind === 'work' ? work.root : main.root) },
      spawn: {
        run: async (_program: string, args: readonly string[]) => {
          const stdout = git([...args].join(' '));
          return { stdout, stderr: '', exitCode: stdout === '' ? 1 : 0 };
        },
      },
      redaction: { read: async (use: (scope: { text: (text: string) => string }) => unknown) => use({ text: t => t }) },
      clock: {
        nowMs: () => now,
        // A pause is as long as it says, and passes at once.
        sleep: async (ms: number) => {
          now += ms;
        },
      },
      log: { info: (line: string) => logged.push(line) },
      lifecycle: { signal: new AbortController().signal, stopping: () => false },
    },
    ferrets: {
      get: async (id: string) => (id === 'f1' ? ferret : undefined),
      resume: async (id: string) => {
        resumed.push(id);
        const answer = answers.shift() ?? 'started';
        return answer === 'started'
          ? { ok: true as const, value: id }
          : { ok: false as const, error: { code: answer === 'refused' ? 'refused' : 'failed', reason: 'x' } };
      },
    },
    asks: {
      raise: async () => 'A1',
      close: async (id: string) => {
        closed.push(id);
      },
      find: async () => ({ rows: [], next: null }),
      show: async () => ({ state: 'open', waiting: 'me' }),
    },
    state: {
      read: async () => state,
      update: async <T>(change: (file: McpCatalogStateFile) => { file?: McpCatalogStateFile; result: T }) => {
        const done = change(state);
        if (done.file !== undefined) state = done.file;
        return done.result;
      },
    },
    orgs: () => [],
    realFolder: async (path: string) => path,
  } as unknown as RepoFilesFeatureDeps;
  return {
    feature: repoFilesFeature(deps),
    resumed,
    closed,
    logged,
    setState: (next: McpCatalogStateFile) => {
      state = next;
    },
    state: () => state,
    folder: work.folder,
  };
}

/** Lets the loop's pauses (which pass at once here) and the writes between them run. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise<void>(done => setImmediate(done));
};

/** A repository whose approval is `ago` ms old, and one ferret waiting on it. */
const waiting = (ago: number): McpCatalogStateFile => ({
  ...EMPTY_MCP_CATALOG_STATE,
  files: { [KEY]: [{ digest: DIGEST, entries: [], at: new Date(NOW - ago).toISOString() }] },
  waiting: { f1: { key: KEY, digest: DIGEST, ask: 'A1' } },
});

describe('what the repository-files feature reads from Ferrets', () => {
  test('a read of a ferret that is not known is a 404, and of one that is: what its folder and its main checkout would run', async () => {
    const w = await world();
    await expect(w.feature.subsystem.read('nobody')).rejects.toBeInstanceOf(McpInventoryRefusal);
    const read = await w.feature.subsystem.read('f1');
    expect(read.state).toBe('pending');
    expect(read.folder).toBe(w.folder);
    expect(read.entries.map(entry => entry.file)).toEqual(['.claude/settings.json']);
  });

  test('a ferret with no folder here (on another machine) is not one to read', async () => {
    const w = await world();
    const bare = repoFilesFeature({
      ...({} as RepoFilesFeatureDeps),
      kernel: { clock: { nowMs: () => NOW } } as never,
      ferrets: { get: async () => ({ id: 'f2', harness: 'claude-code' }), resume: async () => ({ ok: true }) } as never,
      asks: undefined,
      state: { read: async () => EMPTY_MCP_CATALOG_STATE, update: async () => undefined as never },
      orgs: () => [],
      realFolder: async path => path,
    });
    await expect(bare.subsystem.read('f2')).rejects.toBeInstanceOf(McpInventoryRefusal);
    void w;
  });
});

describe('a boot starts by itself the ferret approved a moment ago', () => {
  test('refused as "not ready yet" once, then started: its row and ask go, one line says how it ended', async () => {
    const w = await world({ answers: ['refused', 'started'], cause: 'start_failed' });
    w.setState(waiting(60_000));
    await w.feature.boot();
    await settle();
    expect(w.resumed).toEqual(['f1', 'f1']);
    expect(w.state().waiting).toEqual({});
    expect(w.closed).toEqual(['A1']);
    expect(w.logged).toEqual(['repo files: f1 retrying', 'repo files: f1 started']);
  });

  test('an answer other than "refused" is never tried again by itself, and the row stays for the button', async () => {
    const w = await world({ answers: ['failed', 'started'], cause: 'start_failed' });
    w.setState(waiting(60_000));
    await w.feature.boot();
    await settle();
    expect(w.resumed).toEqual(['f1']);
    expect(Object.keys(w.state().waiting)).toEqual(['f1']);
    expect(w.logged).toEqual(['repo files: f1 retrying', 'repo files: f1 needs-you']);
  });

  test('a ferret the person stopped is never started, and its row goes', async () => {
    const w = await world({ cause: 'stopped' });
    w.setState(waiting(60_000));
    await w.feature.boot();
    await settle();
    expect(w.resumed).toEqual([]);
    expect(w.state().waiting).toEqual({});
    expect(w.logged.at(-1)).toBe('repo files: f1 stopped');
  });

  test('a ferret that already runs is not started again; a boot leaves an old approval for the button', async () => {
    const running = await world({ stopped: false });
    running.setState(waiting(60_000));
    await running.feature.boot();
    await settle();
    expect(running.resumed).toEqual([]);
    expect(running.state().waiting).toEqual({});

    const old = await world({ cause: 'start_failed' });
    old.setState(waiting(16 * 60_000));
    await old.feature.boot();
    await settle();
    expect(old.resumed).toEqual([]);
    expect(Object.keys(old.state().waiting)).toEqual(['f1']);
    expect(old.logged).toEqual(['repo files: f1 too-old']);
  });

  test('a ferret Ferrets does not know (yet) is tried until the 3 minutes are over, then its row still waits', async () => {
    const w = await world({ cause: 'start_failed' });
    const state = waiting(60_000);
    w.setState({ ...state, waiting: { nobody: state.waiting.f1! } });
    await w.feature.boot();
    await settle();
    expect(w.resumed).toEqual([]);
    expect(Object.keys(w.state().waiting)).toEqual(['nobody']);
    expect(w.closed).toEqual([]);
    expect(w.logged).toEqual(['repo files: nobody retrying', 'repo files: nobody gave-up']);
  });

  test('a change of a ferret that waits is judged by what Ferrets says now', async () => {
    const w = await world({ cause: 'stopped' });
    w.setState(waiting(60_000));
    await w.feature.changed('f1', 'state', false);
    expect(w.state().waiting).toEqual({});
    expect(w.closed).toEqual(['A1']);
  });
});
