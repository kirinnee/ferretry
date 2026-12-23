/**
 * A send to a ferret that was just moved onto another Claude login goes through the REAL mailbox and conversation daemon halves
 * and the REAL Claude Code harness: the message is typed into the pane once, Claude (the stand-in pane) writes it into the
 * conversation it resumed, which is the COPY under a fresh id, and the mailbox's own look at the transcript finds it on the first
 * attempt, so the send is `delivered` and nothing is typed again. Were the transcript still read from the OLD file for the 2 s
 * the binding is remembered, the look would find nothing and the mailbox would retype or leave the send unconfirmed.
 *
 * The pane is a stand-in over a fake Ferrets (as the conversation plugin's own send tests do); the harness, its transcript
 * reads, the launch that makes the copy and the mailbox are the real ones. Synthetic transcripts only: no real `~/.claude`.
 */
import { describe, expect, test } from 'bun:test';
import { appendFile, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import mailboxDaemon from '@ferretry/core-mailbox/daemon';
import type {
  FerretHarness,
  FerretId,
  FerretTurnDocument,
  FerretTurns,
  LaunchSpec,
  RunnerDelivery,
  RunnerHandle,
  Runner,
} from '@ferretry/core-ferrets/contract';
import { fixedClock, MemoryStateFolder, testHost } from '@ferretry/kernel/testing';
import { err, ok, type Instant } from '@ferretry/std';
import { ensureInternalRootBases, nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { CONVERSATION_STATE, ConversationPort } from '../../../contract/index.ts';
import conversationDaemon from '../../../daemon/index.ts';
import { StateSendLedger } from '../../../daemon/delivery/adapters/index.ts';
import { parseSessionId } from '../../../daemon/seams/ferret-id.ts';
import { memoryStatePort } from '../../support/state.ts';
import { wardenStandIn } from '../../support/warden-plugin.ts';
import {
  CLAUDE_CODE_AGENT_HOMES,
  CLAUDE_CODE_HISTORY_ENTRIES,
  CLAUDE_CODE_HISTORY_POOL,
  CLAUDE_CODE_LAUNCH_SETTINGS,
} from '@ferretry/plugin-claude-code/contract';
import { ClaudeHarness } from '../../../../claude-code/daemon/adapters/claude-harness.ts';
import { PaneDirectory } from '../../../../claude-code/daemon/adapters/tmux-pane.ts';

const SOURCE = '0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21';
const NEW_ID = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const FOLDER = '/work/app';
const A = { accountUuid: 'acct-a', organizationUuid: 'org-a' };
const B = { accountUuid: 'acct-b', organizationUuid: 'org-b' };
const POOL = { state: CLAUDE_CODE_HISTORY_POOL.name, entries: CLAUDE_CODE_HISTORY_ENTRIES };
const START = '2026-11-07T09:00:00Z';
const MOVER = ferretId('mover');
const SENDER = ferretId('sender');
const spelled = (folder: string) => folder.replaceAll(/[^a-zA-Z0-9]/gu, '-');

const record = (type: 'user' | 'assistant', n: number) => ({
  type,
  uuid: `${type}${n}`,
  sessionId: SOURCE,
  timestamp: '2026-11-01T10:00:00.000Z',
  message: { role: type, content: type === 'user' ? `question ${n}` : [{ type: 'text', text: `answer ${n}` }] },
});
const owner = { type: 'session-owner', ...A, sessionId: SOURCE };

/** The real harness over a real temp home, a conversation on login A in the shared pool, and the typed keys it was given. */
async function harnessRig(physical: string = FOLDER) {
  const fixture = await mkdtemp(join(tmpdir(), 'claude-account-move-send-'));
  const fyHome = join(fixture, 'fy-home');
  await mkdir(join(fyHome, 'state/claude-code/agent-homes'), { recursive: true });
  for (const folder of ['', 'state', 'state/claude-code', 'state/claude-code/agent-homes'])
    await chmod(join(fyHome, folder), 0o700);
  await ensureInternalRootBases(
    nodeFs(() => crypto.randomUUID()),
    { home: fyHome, plugin: 'claude-code' },
    ['agent-homes', 'harness-history'],
    { historyPool: POOL, stateFiles: [CLAUDE_CODE_AGENT_HOMES, CLAUDE_CODE_HISTORY_POOL] },
  );
  const typed: string[] = [];
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: fyHome, plugin: 'claude-code', worktrees: join(fixture, 'worktrees') },
    ['agent-homes', 'harness-history'],
    () => undefined,
    { historyPool: POOL, stateFiles: [CLAUDE_CODE_AGENT_HOMES, CLAUDE_CODE_HISTORY_POOL] },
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
    spawn: {
      run: async (_program: string, args: readonly string[]) => {
        const at = args.indexOf('-l');
        if (at >= 0) typed.push(String(args[at + 2]));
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
  const spec = (more: Record<string, unknown> = {}): LaunchSpec =>
    ({
      ferret: MOVER,
      name: 'mover',
      role: 'lead',
      harness: 'claude-code',
      folder: FOLDER,
      home: join(fyHome, 'state/claude-code/agent-homes/mover'),
      instructions: [],
      parts: [],
      ...more,
    }) as unknown as LaunchSpec;
  await harness.prepareHome(spec());
  const dir = join(fyHome, 'state/claude-code/history-pool/projects', spelled(physical));
  await mkdir(dir, { recursive: true });
  const file = (id: string) => join(dir, `${id}.jsonl`);
  const records = [owner, record('user', 1), record('assistant', 1), owner, record('user', 2), record('assistant', 2)];
  await writeFile(file(SOURCE), `${records.map(r => JSON.stringify(r)).join('\n')}\n`);
  let resumed: string | undefined;
  const runner = {
    key: 'tmux',
    start: async (run: { command: readonly string[] }) => {
      resumed = run.command[run.command.indexOf('--resume') + 1];
      return ok({ handle: '%7' as RunnerHandle, startedAt: '2026-11-01T10:00:00.000Z' });
    },
    stop: async () => {},
  } as unknown as Runner;
  return {
    harness,
    spec,
    runner,
    file,
    typed,
    resumed: () => resumed,
    remove: async () => await rm(fixture, { recursive: true, force: true }),
  };
}

/** Fake Ferrets whose ONE harness is the real Claude Code harness behind a pane stand-in that writes what it was typed into the conversation. */
class MovedFerrets extends FakeFerrets {
  constructor(private readonly rig: Awaited<ReturnType<typeof harnessRig>>) {
    super();
  }
  readonly delivered: string[] = [];
  private readonly stored: FerretTurnDocument[] = [];

  override async harness(ferret: FerretId): Promise<FerretHarness | undefined> {
    if ((await this.get(ferret)) === undefined) return undefined;
    const { harness } = this.rig;
    const claude = { ferret: MOVER, home: undefined };
    void claude;
    return {
      deliver: async (delivery: RunnerDelivery) => {
        const sent = await harness.deliver(MOVER, '%7' as RunnerHandle, {
          id: `m-${this.delivered.length}`,
          text: delivery.text,
        });
        if (sent.status !== 'delivered') return err({ unconfirmed: true as const, stranded: false });
        this.delivered.push(delivery.text);
        // Claude takes the Enter and writes the user record into the conversation IT resumed.
        const into = this.rig.resumed();
        if (into !== undefined)
          await appendFile(
            this.rig.file(into),
            `${JSON.stringify({ type: 'user', uuid: `u${this.delivered.length}`, sessionId: into, timestamp: '2026-11-07T09:00:05.000Z', message: { role: 'user', content: delivery.text } })}\n`,
          );
        return ok('turn-started' as const);
      },
      queue: async () => ok('held' as const),
      interrupt: async () => ok({ pressed: true, working: false }),
      observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false }),
      heldAt: async () => ok(undefined),
      submitComposer: async () => ok('absent' as const),
      // Bound to the ferret, as Ferrets hands it out: the REAL harness read, the same one a send's proof look uses.
      transcript: {
        read: async (after?: string, limit?: number) => await harness.transcript.read(MOVER, after, limit),
        readCovering:
          harness.transcript.readCovering === undefined
            ? undefined
            : async (since: Instant) => await harness.transcript.readCovering?.(MOVER, since),
        follow: (signal: AbortSignal) => harness.transcript.follow(MOVER, signal),
        find: async (entry: string) => await harness.transcript.find(MOVER, entry),
      },
    } as unknown as FerretHarness;
  }

  async turns(ferret: FerretId): Promise<FerretTurns | undefined> {
    if ((await this.get(ferret)) === undefined) return undefined;
    const base: FerretTurns = { list: async () => this.stored };
    return {
      ...base,
      write: async request => {
        const turn = this.stored.length + 2;
        this.stored.push({ turn, text: request.document.trimEnd() });
        return { turn, file: `/state/turns/turn-${String(turn).padStart(3, '0')}.md` };
      },
      writeQueued: async sendId => `/state/channel/queued-${sendId}.md`,
      clearMarkers: async () => undefined,
    };
  }
}

const settle = async (): Promise<void> => {
  for (let round = 0; round < 25; round += 1) await Bun.sleep(0);
};

/**
 * `physical` is the folder Claude keyed the conversation by: the ferret's own folder, unless that is a link (`/work/app` to
 * `/real/app`), when Claude spells the REAL path while Ferretry records the logical one.
 */
async function sendAfterMove(physical: string): Promise<void> {
  const rig = await harnessRig(physical);
  try {
    // The ferret ran on the source: its transcript was read there a moment ago (the binding is remembered for 2 s).
    await writeFile(
      join(rig.spec().home as unknown as string, 'conversation.json'),
      JSON.stringify({ format: 1, id: SOURCE, cwd: FOLDER }),
    );
    // (A linked folder's first launch recorded the logical spelling only, so its source was never read by Ferretry before the move.)
    if (physical === FOLDER)
      expect((await rig.harness.transcript.read(MOVER)).map(entry => entry.id)).toContain('user1');
    // The move:the relaunch resumes a COPY owned by the target login.
    const started = await rig.harness.resume(rig.spec({ account: B }), rig.runner, { names: [] } as never, SOURCE);
    expect(started.ok && started.value.harnessConversation).toBe(NEW_ID);
    expect(rig.resumed()).toBe(NEW_ID);

    const ferrets = new MovedFerrets(rig);
    ferrets.add({ id: MOVER, state: 'idle' });
    ferrets.add({ id: SENDER, state: 'idle' });
    const state = memoryStatePort(CONVERSATION_STATE);
    const implementation = {
      ...conversationDaemon,
      build: (ctx: Parameters<NonNullable<typeof conversationDaemon.build>>[0]) => {
        const build = conversationDaemon.build;
        if (build === undefined) throw new Error('the conversation daemon half has no build');
        return build({ ...ctx, kernel: { ...ctx.kernel, state } });
      },
    } as typeof conversationDaemon;
    const clock = fixedClock(START);
    const host = await testHost({
      plugins: [mailboxDaemon, implementation, wardenStandIn],
      fakes: { ferrets, asks: new StubAsksV2() },
      clock,
    });
    await settle();
    const text = 'Please confirm the move landed and tell me which login you are on.';
    // A blocker goes at once, through the mailbox's first look.
    const sent = await host
      .provided(ConversationPort)
      .send(MOVER, { kind: 'ferret', ferret: SENDER }, { message: text, sendId: 's-moved', label: 'blocker' });

    // Typed into the pane ONCE, the transcript read found it in the COPY on that first look, and the send is delivered.
    expect(ferrets.delivered).toHaveLength(1);
    expect(rig.typed.filter(keys => keys.includes('Please confirm the move landed'))).toHaveLength(1);
    expect(sent).toMatchObject({ ok: true });
    // The mailbox's own look settles the send as DELIVERED on its first attempt, with no second typing.
    // The look reads the transcript from disk, so each virtual step also waits a real moment for it to finish.
    const ledger = new StateSendLedger(state, { now: () => START as Instant });
    const rowOf = async () => (await ledger.list(parseSessionId(MOVER))).find(entry => entry.sendId === 's-moved');
    for (let spent = 0; spent < 5 * 60_000 && (await rowOf())?.fate !== 'delivered'; spent += 10_000) {
      await clock.advance(10_000);
      await settle();
      await Bun.sleep(20);
    }
    const row = await rowOf();
    expect(row).toMatchObject({ fate: 'delivered' });
    expect(ferrets.delivered).toHaveLength(1);
    await host.stop();
  } finally {
    await rig.remove();
  }
}

describe('a send to a ferret just moved onto another Claude login, through the real mailbox', () => {
  test('the first send is typed once, found in the copy on attempt 1 and delivered: nothing is typed again', async () => {
    await sendAfterMove(FOLDER);
  });

  test('the same when Claude kept the conversation under the PHYSICAL folder spelling of a linked folder', async () => {
    await sendAfterMove('/real/app');
  });
});
