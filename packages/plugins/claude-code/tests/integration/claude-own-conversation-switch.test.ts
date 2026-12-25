/**
 * CLAUDE SWITCHES CONVERSATION BY ITSELF, inside a running ferret: at its screen "This session belongs to another account" >
 * Copy and continue it writes a NEW transcript and goes on in it. Every carried record names the old conversation
 * (`forkedFrom.sessionId`: measured on four real copies, Claude Code 2.1.353, 2026-12-22). `/clear` starts a new one the same way, with
 * no such mark. Ferretry must read the conversation the ferret is really in, or a delivered message never counts as read and
 * is typed again. Synthetic transcripts only.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchSpec, Runner } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { type Instant, ok } from '@ferretry/std';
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
import { homeConversationRecord } from '../../daemon/lib/harness/run.ts';
import { PaneDirectory } from '../../daemon/adapters/tmux-pane.ts';

const SOURCE = '0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21';
const NEW_ID = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const THIRD = '55555555-5555-4555-8555-555555555555';
const FOLDER = '/work/app';
const A = { accountUuid: 'acct-a', organizationUuid: 'org-a' };
const B = { accountUuid: 'acct-b', organizationUuid: 'org-b' };
const POOL = { state: CLAUDE_CODE_HISTORY_POOL.name, entries: CLAUDE_CODE_HISTORY_ENTRIES };
let fixture: string;
let fyHome: string;
/** The injected clock: the reader's memory of its file (BINDING_MS) is judged on it, never on a real wait. */
let nowMs = Date.parse('2026-11-01T10:00:00.000Z');

const homeOf = (ferret: string) => join(fyHome, 'state/claude-code/agent-homes', ferret);
const spelled = (folder: string) => folder.replaceAll(/[^a-zA-Z0-9]/gu, '-');
const poolFile = (id: string) =>
  join(fyHome, 'state/claude-code/history-pool/projects', spelled(FOLDER), `${id}.jsonl`);

beforeEach(async () => {
  nowMs = Date.parse('2026-11-01T10:00:00.000Z');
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
    clock: { sleep: async () => {}, after: () => () => {}, nowMs: () => nowMs } as never,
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

  /** A copy as a real Claude 2.1.353 writes it (measured): the lineage record near the top, every carried record in the new id. */
  const derived = (id: string, sessions: readonly { id: string; via: string }[]) => ({
    type: 'derived-from',
    v: 1,
    sessionId: id,
    sessions: sessions.map(entry => ({ type: 'claude_code_session', ...entry })),
  });
  const carried = (id = NEW_ID) => owned.map(record => ({ ...record, sessionId: id }));
  const copied = (id = NEW_ID, from = SOURCE) => [
    owner(A, id),
    derived(id, [{ id: from, via: 'branch' }]),
    ...carried(id),
  ];
  /** An older Claude's copy: no lineage record, every carried record marked `forkedFrom`. */
  const markedCopy = (id = NEW_ID, from = SOURCE) =>
    owned.map(record => ({
      ...record,
      sessionId: id,
      ...('uuid' in record ? { forkedFrom: { sessionId: from, messageUuid: record.uuid } } : {}),
    }));
  const writeConversation = async (id: string, records: readonly unknown[]) =>
    await writeFile(poolFile(id), `${records.map(r => JSON.stringify(r)).join('\n')}\n`);
  /** A ferret resumed in the source conversation. */
  async function resumedFerret() {
    await seed(owned);
    const harness = build();
    await harness.resume(spec(), runner(), { names: [] } as never, SOURCE).catch(() => undefined);
    await harness.resume(spec({ account: A }), runner(), { names: [] } as never, SOURCE);
    return harness;
  }
  const proof = async (harness: ClaudeHarness, reported: string, bound = SOURCE) =>
    await harness.followedConversation({ ferret: 'mover' as FerretId, reported, bound });
  const homeRecord = async () =>
    JSON.parse(await readFile(join(homeOf('mover'), 'conversation.json'), 'utf8').catch(() => '{}')) as {
      id?: string;
    };
  const refused = { proved: false };

  test('after Copy and continue the proof says yes, the switch is written, and a message in the new conversation is read', async () => {
    const harness = await resumedFerret();
    await writeConversation(NEW_ID, [...copied(), { ...turn(3, 'user'), sessionId: NEW_ID }]);
    expect(await said(harness)).not.toContain('user3'); // before the switch: the reader still opens the old file
    expect(await proof(harness, NEW_ID)).toMatchObject({ proved: true, cleared: false });
    expect(await harness.followConversation('mover' as FerretId, NEW_ID)).toBe(true);
    // The same instant on the injected clock: the reader's 2 s memory of the old file was dropped, not waited out.
    expect(await said(harness)).toContain('user3');
  });

  test('the switch is the reader’s only: without it nothing changes, and a second one is idempotent and says it changed nothing', async () => {
    const harness = await resumedFerret();
    await writeConversation(NEW_ID, [...copied(), { ...turn(3, 'user'), sessionId: NEW_ID }]);
    nowMs += 10_000;
    expect(await said(harness)).not.toContain('user3');
    expect(await harness.followConversation('mover' as FerretId, NEW_ID)).toBe(true);
    expect(await harness.followConversation('mover' as FerretId, NEW_ID)).toBe(false);
    expect((await homeRecord()).id).toBe(NEW_ID);
    expect(await said(harness)).toContain('user3');
  });

  test('the proof says how long the new file is, so a spend boundary can be put at the end of what a copy carried', async () => {
    const harness = await resumedFerret();
    await writeConversation(NEW_ID, copied());
    const size = (await readFile(poolFile(NEW_ID))).byteLength;

    expect(await proof(harness, NEW_ID)).toEqual({ proved: true, cleared: false, size });
  });

  test('/clear is proved by the lineage the new file carries, and says it was a clear', async () => {
    const harness = await resumedFerret();
    await writeConversation(NEW_ID, [owner(A, NEW_ID), derived(NEW_ID, [{ id: SOURCE, via: 'clear' }])]);

    expect(await proof(harness, NEW_ID)).toMatchObject({ proved: true, cleared: true });
  });

  test('a /clear missed while the daemon was down is caught up: the held id may stand earlier in the lineage', async () => {
    const harness = await resumedFerret();
    const middle = '2c2c2c2c-2c2c-42c2-82c2-2c2c2c2c2c2c';
    await writeConversation(NEW_ID, [
      derived(NEW_ID, [
        { id: SOURCE, via: 'clear' },
        { id: middle, via: 'branch' },
        { id: middle, via: 'compact' },
      ]),
    ]);

    expect(await proof(harness, NEW_ID)).toMatchObject({ proved: true, cleared: true });
  });

  test('a lineage that is not this ferret’s own is refused: a background copy, an unknown step, a held id that is not in it', async () => {
    const harness = await resumedFerret();
    const cases: readonly (readonly { id: string; via: string }[])[] = [
      [{ id: SOURCE, via: 'background' }],
      [
        { id: SOURCE, via: 'clear' },
        { id: THIRD, via: 'background' },
      ],
      [{ id: SOURCE, via: 'teleport' }],
      [{ id: THIRD, via: 'branch' }],
      [],
    ];
    for (const sessions of cases) {
      await writeConversation(NEW_ID, [derived(NEW_ID, sessions)]);
      expect(await proof(harness, NEW_ID)).toMatchObject(refused);
    }
    // A step the held id comes BEFORE is judged, one before it is not: background first, then the held id, is a yes.
    await writeConversation(NEW_ID, [
      derived(NEW_ID, [
        { id: THIRD, via: 'background' },
        { id: SOURCE, via: 'clear' },
      ]),
    ]);
    expect(await proof(harness, NEW_ID)).toMatchObject({ proved: true });
  });

  test('a lineage that is odd, or about another conversation, is refused', async () => {
    const harness = await resumedFerret();
    const odd: readonly Record<string, unknown>[] = [
      { ...derived(NEW_ID, [{ id: SOURCE, via: 'branch' }]), v: 2 },
      { ...derived(NEW_ID, [{ id: SOURCE, via: 'branch' }]), sessionId: THIRD },
      { type: 'derived-from', v: 1, sessionId: NEW_ID, sessions: 'not a list' },
      { type: 'derived-from', v: 1, sessionId: NEW_ID, sessions: [null] },
      { type: 'derived-from', v: 1, sessionId: NEW_ID, sessions: [{ id: SOURCE }] },
      { type: 'derived-from', v: 1, sessionId: NEW_ID, sessions: [{ id: SOURCE, via: 7 }] },
    ];
    for (const record of odd) {
      await writeConversation(NEW_ID, [record]);
      expect(await proof(harness, NEW_ID)).toMatchObject(refused);
    }
    // A record of another conversation inside the file, whatever the lineage says.
    await writeConversation(NEW_ID, [...copied(), { ...turn(3, 'user'), sessionId: THIRD }]);
    expect(await proof(harness, NEW_ID)).toMatchObject(refused);
  });

  test('an older Claude: a copy whose carried records name the held conversation is followed, a /clear (no mark at all) is not', async () => {
    const harness = await resumedFerret();
    await writeConversation(NEW_ID, markedCopy());
    expect(await proof(harness, NEW_ID)).toMatchObject({ proved: true, cleared: false });
    // No lineage and no mark: a new file of the same folder, which nothing proves is this ferret's (it is not guessed by time).
    await writeConversation(NEW_ID, [{ ...turn(1, 'user'), sessionId: NEW_ID, timestamp: '2099-01-01T00:00:00.000Z' }]);
    expect(await proof(harness, NEW_ID)).toMatchObject(refused);
  });

  test('a file with complete records but no lineage and no mark yet is still being started: looked at again, not refused for good', async () => {
    const harness = await resumedFerret();
    // Claude writes the records first and the lineage line after: for a moment there is nothing that says where it came from.
    await writeConversation(NEW_ID, [owner(A, NEW_ID), { ...turn(1, 'user'), sessionId: NEW_ID }]);
    expect(await proof(harness, NEW_ID)).toMatchObject({ proved: false, missing: true });
    await writeConversation(NEW_ID, copied());
    expect(await proof(harness, NEW_ID)).toMatchObject({ proved: true });
    // A mark that names a THIRD conversation is an answer, not a wait.
    await writeConversation(NEW_ID, markedCopy(NEW_ID, THIRD));
    expect(await proof(harness, NEW_ID)).toEqual({ proved: false, why: expect.any(String) });
  });

  test('an older Claude: a copy that names a THIRD conversation, an odd mark and a line that is not JSON are refused', async () => {
    const harness = await resumedFerret();
    await writeConversation(NEW_ID, markedCopy(NEW_ID, THIRD));
    expect(await proof(harness, NEW_ID)).toMatchObject(refused);
    for (const mark of [null, 'text', { sessionId: 7 }, { messageUuid: 'x' }, {}]) {
      await writeConversation(NEW_ID, [...markedCopy(), { ...turn(4, 'user'), sessionId: NEW_ID, forkedFrom: mark }]);
      expect(await proof(harness, NEW_ID)).toMatchObject(refused);
    }
    await writeFile(
      poolFile(NEW_ID),
      `${JSON.stringify(markedCopy()[0])}\nthis is not json\n${JSON.stringify(markedCopy()[1])}\n`,
    );
    expect(await proof(harness, NEW_ID)).toMatchObject(refused);
    await writeFile(poolFile(NEW_ID), `${JSON.stringify(derived(NEW_ID, [{ id: SOURCE, via: 'branch' }]))}\n[1,2]\n`);
    expect(await proof(harness, NEW_ID)).toMatchObject(refused);
  });

  test('a link in place of the file, a file in another folder and the bound id itself are refused', async () => {
    const harness = await resumedFerret();
    await writeConversation('elsewhere', copied('elsewhere'));
    await symlink(poolFile('elsewhere'), poolFile(NEW_ID));
    expect(await proof(harness, NEW_ID)).toMatchObject(refused);
    expect(await proof(harness, SOURCE)).toMatchObject(refused);
    expect(await proof(harness, '../escape')).toMatchObject(refused);
    // Another project folder holds a perfectly good copy: it is not this ferret's folder, so it is not there.
    const other = join(fyHome, 'state/claude-code/history-pool/projects', spelled('/work/other'));
    await mkdir(other, { recursive: true });
    const elsewhere = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
    await writeFile(
      join(other, `${elsewhere}.jsonl`),
      `${JSON.stringify(derived(elsewhere, [{ id: SOURCE, via: 'branch' }]))}\n`,
    );
    expect(await proof(harness, elsewhere)).toMatchObject({ proved: false, missing: true });
  });

  test('a file that is not there yet says so, and is proved once it is', async () => {
    const harness = await resumedFerret();
    expect(await proof(harness, NEW_ID)).toMatchObject({ proved: false, missing: true });
    await writeConversation(NEW_ID, copied());
    expect(await proof(harness, NEW_ID)).toMatchObject({ proved: true });
  });

  test('only the front of a very long file is read: the lineage near its top is found, a record too long to read is not waited for', async () => {
    const harness = await resumedFerret();
    const giant = `${JSON.stringify({ type: 'assistant', sessionId: NEW_ID, text: 'x'.repeat(6 * 1024 * 1024) })}\n`;
    const front = copied()
      .map(r => JSON.stringify(r))
      .join('\n');
    await writeFile(poolFile(NEW_ID), `${front}\n${giant}`);
    expect(await proof(harness, NEW_ID)).toMatchObject({ proved: true, cleared: false });
    // A first record longer than the whole window: nothing complete to read, which waiting does not change.
    await writeFile(poolFile(NEW_ID), giant);
    expect(await proof(harness, NEW_ID)).toEqual({ proved: false, why: expect.any(String) });
    // An old conversation opened with /resume: readable records that never say where it came from. Its front is written for good.
    await writeFile(poolFile(NEW_ID), `${JSON.stringify(owner(A, NEW_ID))}\n${giant}`);
    expect(await proof(harness, NEW_ID)).toEqual({ proved: false, why: expect.any(String) });
  });

  describe('back onto an earlier conversation of its own (/clear, then /resume of the old one in the pane)', () => {
    const LATER = '7d7d7d7d-7d7d-47d7-87d7-7d7d7d7d7d7d';
    /** The ferret went on in `held`: its file's lineage is `steps`, and the record and the home name it. */
    async function wentOnIn(held: string, steps: readonly { id: string; via: string }[]) {
      const harness = await resumedFerret();
      await writeConversation(held, [derived(held, steps), { ...turn(3, 'user'), sessionId: held }]);
      await harness.followConversation('mover' as FerretId, held);
      return harness;
    }

    test('is proved by the held conversation’s own lineage, at once, and the old conversation is read again', async () => {
      const harness = await wentOnIn(NEW_ID, [{ id: SOURCE, via: 'clear' }]);
      const size = (await readFile(poolFile(SOURCE))).byteLength;

      // Not `missing`: the old file says nothing about where it came from, and is not waited for.
      expect(await proof(harness, SOURCE, NEW_ID)).toEqual({ proved: true, cleared: true, back: true, size });
      expect(await said(harness)).toContain('user3');
      expect(await harness.followConversation('mover' as FerretId, SOURCE)).toBe(true);
      expect(await said(harness)).toContain('user2');
      expect(await said(harness)).not.toContain('user3');
    });

    test('over several steps: A, B, C and back to A or to B; and from a copy, which misses what the copy said since', async () => {
      const harness = await wentOnIn(LATER, [
        { id: SOURCE, via: 'clear' },
        { id: NEW_ID, via: 'compact' },
        { id: NEW_ID, via: 'clear' },
      ]);
      await writeConversation(NEW_ID, [derived(NEW_ID, [{ id: SOURCE, via: 'clear' }])]);

      expect(await proof(harness, SOURCE, LATER)).toMatchObject({ proved: true });
      expect(await proof(harness, NEW_ID, LATER)).toMatchObject({ proved: true });

      await writeConversation(NEW_ID, copied());
      expect(await proof(harness, SOURCE, NEW_ID)).toMatchObject({ proved: true, cleared: true });
    });

    test('is only a word about where the held one came from: a Ferretry fork names its source so, marked `back` for Ferrets to judge', async () => {
      const harness = await wentOnIn(NEW_ID, [{ id: SOURCE, via: 'clear' }]);
      // A fork of ANOTHER ferret's conversation: the carried records under the new id, the source named on the environment line.
      await writeConversation(NEW_ID, [
        ...carried(),
        { ...turn(4, 'user'), sessionId: NEW_ID, forkedFrom: { sessionId: SOURCE } },
      ]);

      expect(await proof(harness, SOURCE, NEW_ID)).toMatchObject({ proved: true, back: true });
      // A step forward is never marked so.
      await writeConversation(LATER, [derived(LATER, [{ id: NEW_ID, via: 'clear' }])]);
      expect(await proof(harness, LATER, NEW_ID)).toEqual({ proved: true, cleared: true, size: expect.any(Number) });
    });

    test('is not asked for an old file that is odd: a record of another conversation, an unreadable mark, an odd lineage', async () => {
      const harness = await wentOnIn(NEW_ID, [{ id: SOURCE, via: 'clear' }]);
      const odd: readonly (readonly unknown[])[] = [
        [...owned, { ...turn(9, 'user'), sessionId: THIRD }],
        [...owned, { ...turn(9, 'user'), forkedFrom: { sessionId: 7 } }],
        [...owned, { ...turn(9, 'user'), forkedFrom: { sessionId: THIRD } }, { ...turn(10, 'user'), forkedFrom: null }],
        [{ ...derived(SOURCE, [{ id: THIRD, via: 'clear' }]), v: 2 }, ...owned],
        [{ type: 'derived-from', v: 1, sessionId: SOURCE, sessions: [{ id: THIRD }] }, ...owned],
        [{ type: 'derived-from', v: 1, sessionId: SOURCE, sessions: [{ id: 7, via: 'clear' }] }, ...owned],
      ];
      for (const records of odd) {
        await writeConversation(SOURCE, records);
        expect(await proof(harness, SOURCE, NEW_ID)).toMatchObject(refused);
      }
      // An old file that itself came from somewhere else, in good shape, is the ordinary case of a longer chain.
      for (const records of [
        [derived(SOURCE, [{ id: THIRD, via: 'clear' }]), ...owned],
        [...owned, { ...turn(9, 'user'), forkedFrom: { sessionId: THIRD } }],
      ]) {
        await writeConversation(SOURCE, records);
        expect(await proof(harness, SOURCE, NEW_ID)).toMatchObject({ proved: true, back: true });
      }
    });

    test('and a /clear after that is followed like any other', async () => {
      const harness = await wentOnIn(NEW_ID, [{ id: SOURCE, via: 'clear' }]);
      expect(await harness.followConversation('mover' as FerretId, SOURCE)).toBe(true);
      await writeConversation(LATER, [
        derived(LATER, [
          { id: SOURCE, via: 'resume' },
          { id: SOURCE, via: 'clear' },
        ]),
      ]);

      expect(await proof(harness, LATER, SOURCE)).toMatchObject({ proved: true, cleared: true });
    });

    test('a stranger’s conversation and one behind a background copy are refused', async () => {
      const harness = await wentOnIn(NEW_ID, [{ id: SOURCE, via: 'clear' }]);
      await writeConversation(THIRD, [{ ...turn(1, 'user'), sessionId: THIRD }]);
      expect(await proof(harness, THIRD, NEW_ID)).toMatchObject(refused);

      for (const steps of [
        [{ id: SOURCE, via: 'background' }],
        [
          { id: SOURCE, via: 'clear' },
          { id: THIRD, via: 'background' },
        ],
      ]) {
        await writeConversation(NEW_ID, [derived(NEW_ID, steps)]);
        expect(await proof(harness, SOURCE, NEW_ID)).toMatchObject(refused);
      }
    });

    test('a held file that is gone, is a link, or cannot be read proves nothing', async () => {
      const harness = await wentOnIn(NEW_ID, [{ id: SOURCE, via: 'clear' }]);
      const good = await readFile(poolFile(NEW_ID), 'utf8');
      await writeFile(poolFile(NEW_ID), `${good}this is not json\n`);
      expect(await proof(harness, SOURCE, NEW_ID)).toMatchObject(refused);
      await rm(poolFile(NEW_ID));
      expect(await proof(harness, SOURCE, NEW_ID)).toMatchObject(refused);
      await writeFile(poolFile('elsewhere'), good);
      await symlink(poolFile('elsewhere'), poolFile(NEW_ID));
      expect(await proof(harness, SOURCE, NEW_ID)).toMatchObject(refused);
      expect((await homeRecord()).id).toBe(NEW_ID);
    });

    test('the old conversation itself must be a plain file of the project folder', async () => {
      const harness = await wentOnIn(NEW_ID, [{ id: SOURCE, via: 'clear' }]);
      await writeConversation('elsewhere', owned);
      await rm(poolFile(SOURCE));
      expect(await proof(harness, SOURCE, NEW_ID)).toMatchObject({ proved: false, missing: true });
      await symlink(poolFile('elsewhere'), poolFile(SOURCE));
      expect(await proof(harness, SOURCE, NEW_ID)).toMatchObject(refused);
    });
  });

  describe('another conversation of this ferret that began after an instant (the guard against typing a delivered message again)', () => {
    const LONG_AGO = '2020-01-01T00:00:00.000Z' as Instant;
    const NEVER = '2999-01-01T00:00:00.000Z' as Instant;
    const MOVER = 'mover' as FerretId;
    const poolFolder = (folder: string) => join(fyHome, 'state/claude-code/history-pool/projects', spelled(folder));
    /** A ferret whose home names SOURCE (as a launch writes it), in a pool folder holding that conversation. */
    const launched1 = async () => {
      await seed(owned);
      const harness = build();
      await harness.resume(spec({ login: 'main', account: A }), runner(), { names: [] } as never, SOURCE);
      return harness;
    };

    test('names a conversation in the ferret’s own project folder written since the instant, never the bound one', async () => {
      const harness = await launched1();
      await writeFile(join(poolFolder(FOLDER), `${NEW_ID}.jsonl`), `${JSON.stringify(turn(1, 'user'))}\n`);
      await mkdir(poolFolder('/work/other'), { recursive: true });
      await writeFile(join(poolFolder('/work/other'), `${THIRD}.jsonl`), `${JSON.stringify(turn(1, 'user'))}\n`);
      expect(await harness.transcript.newerConversations!(MOVER, LONG_AGO)).toEqual([NEW_ID]);
      expect(await harness.transcript.newerConversations!(MOVER, NEVER)).toEqual([]);
    });

    test('throws, never answers "nothing newer", when the look cannot be made (no home record, a torn one, a time that is not a time)', async () => {
      // No home record yet: the ferret was never launched.
      await expect(build().transcript.newerConversations!(MOVER, LONG_AGO)).rejects.toThrow();
      const harness = await launched1();
      expect(await harness.transcript.newerConversations!(MOVER, LONG_AGO)).toEqual([]);
      await expect(harness.transcript.newerConversations!(MOVER, 'soon' as Instant)).rejects.toThrow();
      // The conversation folder is gone.
      await rm(poolFolder(FOLDER), { recursive: true, force: true });
      await expect(harness.transcript.newerConversations!(MOVER, LONG_AGO)).rejects.toThrow();
      // The home record is torn.
      await writeFile(join(homeOf('mover'), 'conversation.json'), '{"format":1,"id":');
      await expect(harness.transcript.newerConversations!(MOVER, LONG_AGO)).rejects.toThrow();
    });

    test('does not count a conversation another ferret of this machine holds, and counts one nobody is known to hold', async () => {
      const harness = await launched1();
      await writeFile(join(poolFolder(FOLDER), `${NEW_ID}.jsonl`), `${JSON.stringify(turn(1, 'user'))}\n`);
      await writeFile(join(poolFolder(FOLDER), `${THIRD}.jsonl`), `${JSON.stringify(turn(1, 'user'))}\n`);
      await mkdir(homeOf('other'), { recursive: true });
      await writeFile(join(homeOf('other'), 'conversation.json'), homeConversationRecord(NEW_ID, FOLDER));
      expect(await harness.transcript.newerConversations!(MOVER, LONG_AGO)).toEqual([THIRD]);
    });
  });

  describe('a /clear by a Claude that writes no lineage is proved by the message Ferretry itself typed', () => {
    const THIRD_ID = '55555555-5555-4555-8555-555555555555';
    const soon = () => new Date(Date.now() + 5_000).toISOString();
    const userRecord = (text: string, at = soon(), id = NEW_ID) => ({
      type: 'user',
      uuid: `u-${text.length}`,
      sessionId: id,
      timestamp: at,
      message: { role: 'user', content: text },
    });
    const typeInto = async (harness: ClaudeHarness, id: string, text: string) =>
      await harness.deliver('mover' as FerretId, '%7' as never, { id, text } as never);

    test('the new file holds the text typed since: proved, and a clear', async () => {
      const harness = await resumedFerret();
      await typeInto(harness, 'm1', 'hello after the clear');
      await writeConversation(NEW_ID, [userRecord('hello after the clear')]);
      expect(await proof(harness, NEW_ID)).toMatchObject({ proved: true, cleared: true });
    });

    test('a file with no text of ours, an empty new conversation, or only a part of our text is not proved', async () => {
      const harness = await resumedFerret();
      await typeInto(harness, 'm1', 'hello after the clear');
      await writeConversation(NEW_ID, [userRecord('typed by hand at the keyboard')]);
      expect(await proof(harness, NEW_ID)).toMatchObject(refused);
      await writeConversation(NEW_ID, [userRecord('hello after the clear, and more')]);
      expect(await proof(harness, NEW_ID)).toMatchObject(refused);
      await writeConversation(NEW_ID, [{ type: 'system', subtype: 'x', sessionId: NEW_ID, timestamp: soon() }]);
      expect(await proof(harness, NEW_ID)).toMatchObject(refused);
    });

    test('nothing typed lately (a daemon restart empties the memory, or the text is older than ten minutes) proves nothing, and the next typed text does', async () => {
      const first = await resumedFerret();
      await typeInto(first, 'm1', 'before the restart');
      await writeConversation(NEW_ID, [userRecord('before the restart')]);
      const restarted = build();
      await restarted.resume(spec({ account: A }), runner(), { names: [] } as never, SOURCE);
      expect(await proof(restarted, NEW_ID)).toMatchObject(refused);
      await typeInto(restarted, 'm2', 'after the restart');
      await writeConversation(NEW_ID, [userRecord('before the restart'), userRecord('after the restart')]);
      expect(await proof(restarted, NEW_ID)).toMatchObject({ proved: true, cleared: true });
      nowMs += 11 * 60 * 1000;
      expect(await proof(restarted, NEW_ID)).toMatchObject(refused);
    });

    test('a file that began BEFORE the held conversation stopped growing is not proved: both are alive', async () => {
      const harness = await resumedFerret();
      await typeInto(harness, 'm1', 'hello after the clear');
      await writeConversation(NEW_ID, [
        userRecord('hello after the clear', new Date(Date.now() - 60_000).toISOString()),
      ]);
      expect(await proof(harness, NEW_ID)).toMatchObject(refused);
    });

    test('two newer files nobody holds: none is proved; one that ANOTHER ferret’s home holds does not count', async () => {
      const harness = await resumedFerret();
      await typeInto(harness, 'm1', 'hello after the clear');
      await writeConversation(NEW_ID, [userRecord('hello after the clear')]);
      await writeConversation(THIRD_ID, [userRecord('written by a Claude started by hand', soon(), THIRD_ID)]);
      expect(await proof(harness, NEW_ID)).toMatchObject(refused);
      await mkdir(homeOf('other'), { recursive: true });
      await writeFile(join(homeOf('other'), 'conversation.json'), homeConversationRecord(THIRD_ID, FOLDER));
      expect(await proof(harness, NEW_ID)).toMatchObject({ proved: true, cleared: true });
    });

    test('the lineage still decides first: a file that names another origin is refused though it holds our text', async () => {
      const harness = await resumedFerret();
      await typeInto(harness, 'm1', 'hello after the clear');
      await writeConversation(NEW_ID, [
        derived(NEW_ID, [{ id: THIRD_ID, via: 'clear' }]),
        userRecord('hello after the clear'),
      ]);
      expect(await proof(harness, NEW_ID)).toMatchObject(refused);
    });
  });

  test("Claude's hooks tell the daemon which conversation it is in", () => {
    const start = CLAUDE_SIGNAL_HOOKS.SessionStart as readonly { readonly matcher?: string }[];
    expect(start.some(group => group.matcher !== 'compact')).toBe(true);
    expect(JSON.stringify(CLAUDE_SIGNAL_HOOKS)).toContain('session_id');
    expect(JSON.stringify(CLAUDE_SIGNAL_HOOKS.UserPromptSubmit)).toContain('session_id');
  });
});
