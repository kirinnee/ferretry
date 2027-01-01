import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mailboxDaemon from '@ferretry/core-mailbox/daemon';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type {
  FerretHarness,
  FerretId,
  FerretTurnAuthor,
  FerretTurnDocument,
  FerretTurns,
  HarnessQueueOptions,
  LaunchOrigin,
  ResumeOptions,
  RunnerDelivery,
  StartFailure,
  TranscriptEntry,
} from '@ferretry/core-ferrets/contract';
import { PERSON_ORIGIN, queuedMessageName } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { RouteHandler, StatePort } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { state as kernelState } from '@ferretry/kernel/host';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import type { Instant, Result } from '@ferretry/std';
import { err, ok } from '@ferretry/std';
import { CONVERSATION_STATE, ConversationPort, QUEUE_BLOB_STATE } from '../../../contract/index.ts';
import { ClientConversationGateway } from '../../../cli/lib/gateway.ts';
import daemon from '../../../daemon/index.ts';
import { OldDrawings } from '../../../daemon/turns/lib/old-drawings.ts';
import { StateSendLedger } from '../../../daemon/delivery/adapters/index.ts';
import { StateQueueStore } from '../../../daemon/queue/adapters/index.ts';
import { askDeliveryOf } from '../../../daemon/delivery/adapters/ask-delivery.ts';
import { OutboxDrainer } from '../../../../../core/asks/daemon/lib/drainer.ts';
import { START_TRIES } from '../../../../../core/asks/daemon/lib/store/outbox-tries.ts';
import { toldBeside } from '../../../../../core/asks/daemon/lib/topics/standing-items.ts';
import { asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import {
  AGENDA_NOTES,
  DRAWING_NOTES,
  GIT_ACCOUNT_NOTES,
  RULES_NOTES,
  carriedNoteId,
  isCarriedNoteSend,
  parseHandoffPointer,
  queuedPayloadInstruction,
  turnInstruction,
} from '@ferretry/core-mailbox/contract';
import { parseSessionId } from '../../../daemon/seams/ferret-id.ts';
import { callOf } from '../../support/mount-call.ts';
import { memoryStatePort } from '../../support/state.ts';
import { agendaStandIn, gitAccountsStandIn, wardenStandIn } from '../../support/warden-plugin.ts';

/**
 * The #45 send path through the real daemon half: the turn document a send goes by (BG-051), the send tracker that
 * settles a send's fate only on proof (BG-052) and the queued file the ledger names (BG-053). Ferrets is the fake whose
 * harness records every key and whose turn documents are plain recorders; the clock is driven, so a deadline is a number
 * the test advances to. What Ferrets writes to disk (0600, numbering, markers) is proved in its own tests.
 */

const F1 = ferretId('f1');

/** A ferret changed: Conversation follows it for its turn boundaries and the Mailbox for the send tracker's turn guard. */
const fireChanged = (
  built: {
    half?: { hooks: Record<string, unknown> };
    mailbox?: { hooks?: Record<string, unknown> };
  },
  payload: unknown,
): void => {
  for (const half of [built.half, built.mailbox])
    (half?.hooks as Record<string, (p: unknown) => void> | undefined)?.['ferret.changed']?.(payload);
};
const F2 = ferretId('f2');
const F3 = ferretId('f3');
const START = '2026-11-07T09:00:00Z';
const PROOF_AT = '2026-11-07T09:00:01.000Z' as Instant;

/** The pane a runner reads: free at a prompt, or busy at work. */
const IDLE_PANE = { alive: true, dead: false, promptReady: true, activeWork: false } as const;
const BUSY_PANE = { alive: true, dead: false, promptReady: false, activeWork: true } as const;

class SendFerrets extends FakeFerrets {
  /** Every text a key was sent for, in order: typed at the prompt. */
  readonly typed: string[] = [];
  /** Every text put into the harness's own queue. */
  readonly queued: { readonly text: string; readonly options: HarnessQueueOptions | undefined }[] = [];
  readonly documents: { readonly turn: number; readonly document: string }[] = [];
  /** Who each document was written for, beside it (`undefined`: the owner). */
  readonly authors: (FerretTurnAuthor | undefined)[] = [];
  readonly files: { readonly sendId: string; readonly payload: string }[] = [];
  markersCleared = 0;
  busy = false;
  typing = false;
  /** The person's own unsent words the composer holds: every typing is refused around them (409 `composer_occupied`). */
  occupiedBy: string | undefined;
  /** The composer cannot be read: a send is KEPT untyped by the ledger until it reads clear. */
  unreadable = false;
  /** Whether the roster is the WHOLE one (Ferrets' `rosterComplete`): only then is a ferret nobody knows called gone. */
  rosterWhole = false;
  /** Reading a ferret's record fails (an unreadable roster entry). */
  getFails = false;

  async rosterComplete(): Promise<boolean> {
    return this.rosterWhole;
  }

  override async get(ferret: FerretId) {
    if (this.getFails) throw new Error('the roster cannot be read');
    return await super.get(ferret);
  }
  /** What the harness plugin reads of the conversation. */
  transcript: TranscriptEntry[] = [];
  /** Whether Ferrets offers a writer at all, and whether a write fails. */
  writer: 'offered' | 'absent' | 'failing' = 'offered';
  queueFile: 'offered' | 'failing' = 'offered';
  stored: FerretTurnDocument[] = [];

  /** The words the composer holds now (the pointer a Warden or a person would press Enter for). */
  draft: string | undefined;
  /** Every text the tracker asked the pane about. */
  readonly heldAtAsked: string[] = [];
  /** Every Enter pressed for a composer's text. */
  readonly submitted: string[] = [];
  /** What a resume does: types its pointer and says so, is refused, comes back with nothing typed, or fails. */
  resumeAs: 'carries' | 'refuses' | 'nothing' | 'throws' | 'writes-then-fails' = 'carries';
  readonly resumed: {
    readonly ferret: FerretId;
    readonly message?: string;
    readonly actor?: 'warden' | 'peer';
    readonly origin?: LaunchOrigin;
  }[] = [];
  /** The number the next revive's turn document takes. */
  reviveTurn = 5;

  fileOf = (sendId: string): string => `/state/channel/queued-${sendId}.md`;
  turnFileOf = (turn: number): string => `/state/turns/turn-${String(turn).padStart(3, '0')}.md`;

  override async resume(
    ferret: FerretId,
    message?: string,
    options?: ResumeOptions,
  ): Promise<Result<FerretId, StartFailure>> {
    this.resumed.push({
      ferret,
      ...(message === undefined ? {} : { message }),
      ...(options?.actor === undefined ? {} : { actor: options.actor }),
      ...(options?.origin === undefined ? {} : { origin: options.origin }),
    });
    if (this.resumeAs === 'throws') throw new Error('FIXTURE_SECRET the tokens are unavailable');
    if (this.resumeAs === 'refuses') return err({ code: 'refused', reason: 'no runtime is free to relaunch it' });
    if (this.resumeAs === 'writes-then-fails') {
      // Ferrets writes the revive's turn document (with the author the actor maps to) BEFORE the launch, which then fails.
      const author: FerretTurnAuthor | undefined =
        options?.actor === 'peer'
          ? { kind: 'ferret' }
          : options?.actor === 'warden'
            ? { kind: 'ferretry', feature: 'Warden' }
            : undefined;
      this.stored.push({ turn: this.reviveTurn, text: message ?? '', ...(author === undefined ? {} : { by: author }) });
      return err({ code: 'failed', reason: 'the relaunch failed' });
    }
    if (this.resumeAs === 'carries') {
      const turn = this.reviveTurn;
      options?.onCarried?.({ text: turnInstruction(this.turnFileOf(turn)), turn, file: this.turnFileOf(turn) });
    }
    return ok(ferret);
  }

  override async harness(ferret: FerretId): Promise<FerretHarness | undefined> {
    if ((await this.get(ferret)) === undefined) return undefined;
    return {
      deliver: async (delivery: RunnerDelivery) => {
        if (this.unreadable) return err({ refused: 'composer_unreadable' as const });
        if (this.occupiedBy !== undefined)
          return err({ refused: 'composer_occupied' as const, draft: this.occupiedBy });
        if (this.busy) return err({ refused: 'not_ready' as const, why: 'busy' as const });
        this.typed.push(delivery.text);
        return ok('turn-started' as const);
      },
      queue: async (text, options) => {
        this.queued.push({ text, options });
        return ok('held' as const);
      },
      interrupt: async () => ok({ pressed: true, working: false }),
      observe: async () =>
        ok({
          typing: this.typing,
          ...(this.busy ? BUSY_PANE : IDLE_PANE),
          ...(this.draft === undefined ? {} : { draft: this.draft }),
        }),
      heldAt: async text => {
        this.heldAtAsked.push(text);
        return ok(undefined);
      },
      submitComposer: async text => {
        this.submitted.push(text);
        return ok('submitted' as const);
      },
      transcript: {
        read: async () => this.transcript,
        follow: () => {
          throw new Error('unused');
        },
        find: async () => undefined,
      },
    };
  }

  async turns(ferret: FerretId): Promise<FerretTurns | undefined> {
    if ((await this.get(ferret)) === undefined) return undefined;
    const base: FerretTurns = { list: async () => this.stored };
    if (this.writer === 'absent') return base;
    return {
      ...base,
      write: async request => {
        if (this.writer === 'failing') throw new Error('FIXTURE_SECRET disk full');
        const turn = this.documents.length + 2;
        this.documents.push({ turn, document: request.document });
        this.authors.push(request.by);
        this.stored.push({ turn, text: request.document.trimEnd() });
        return { turn, file: this.turnFileOf(turn) };
      },
      writeQueued: async (sendId, payload) => {
        if (this.queueFile === 'failing') throw new Error('FIXTURE_SECRET disk full');
        this.files.push({ sendId, payload });
        return this.fileOf(sendId);
      },
      clearMarkers: async () => {
        this.markersCleared += 1;
      },
    };
  }
}

const userEntry = (text: string, id = 'u-proof'): TranscriptEntry => ({ id, role: 'user', text, at: PROOF_AT });
const otherEntry: TranscriptEntry = { id: 'a-1', role: 'assistant', text: 'FIXTURE reply', at: PROOF_AT };

/** Lets everything a driven timer started run to its end (a look reads a transcript, a pane and a ledger). */
const settle = async (): Promise<void> => {
  for (let round = 0; round < 25; round += 1) await Bun.sleep(0);
};

async function conversation(
  setup: (ferrets: SendFerrets) => void = () => undefined,
  state: StatePort = memoryStatePort(CONVERSATION_STATE),
  secrets: readonly string[] = [],
) {
  const ferrets = new SendFerrets();
  ferrets.add({ id: F1, state: 'idle' });
  ferrets.add({ id: F2, state: 'idle' });
  setup(ferrets);
  const clock = fixedClock(START);
  const built: {
    half?: ReturnType<NonNullable<typeof daemon.build>>;
    mailbox?: ReturnType<NonNullable<typeof mailboxDaemon.build>>;
  } = {};
  const implementation = {
    ...daemon,
    build: (ctx: Parameters<NonNullable<typeof daemon.build>>[0]) => {
      const build = daemon.build;
      if (build === undefined) throw new Error('the conversation daemon half has no build');
      const half = build({ ...ctx, kernel: { ...ctx.kernel, state } });
      built.half = half;
      return half;
    },
  } as typeof daemon;
  const mailbox = {
    ...mailboxDaemon,
    build: (ctx: Parameters<NonNullable<typeof mailboxDaemon.build>>[0]) => {
      const build = mailboxDaemon.build;
      if (build === undefined) throw new Error('the mailbox daemon half has no build');
      const half = build(ctx);
      built.mailbox = half;
      return half;
    },
  } as typeof mailboxDaemon;
  const host = await testHost({
    plugins: [mailbox, implementation, wardenStandIn, agendaStandIn, gitAccountsStandIn],
    fakes: { ferrets, asks: new StubAsksV2() },
    clock,
    secrets,
  });
  await settle();
  const api = () => host.provided(ConversationPort);
  /** The port as Ferretry's Warden holds it: the only consumer that may speak as the Warden or press a pane. */
  const warden = () => host.provided(ConversationPort, 'warden');
  /** The port as Ferretry's Agenda holds it: the only consumer that may leave a note for the next message. */
  const agenda = () => host.provided(ConversationPort, 'agenda');
  /** The port as Git accounts holds it. */
  const gitAccounts = () => host.provided(ConversationPort, 'git-accounts');
  const row = async (sendId: string) => (await api().sends(F1)).sends.find(entry => entry.sendId === sendId);
  /**
   * The row as the ledger holds it, read WITHOUT asking the tracker for a look (a read through the API does ask for one).
   * A test about what a timer settles reads here, so only the tracker's own looks can have moved the fate.
   */
  const stored = async (sendId: string, id: string = 'f1') =>
    (await new StateSendLedger(state, { now: () => START as Instant }).list(parseSessionId(id))).find(
      entry => entry.sendId === sendId,
    );
  /** Moves the driven clock in steps and lets each step's looks finish: a tracker look schedules the next one. */
  const advance = async (totalMs: number, stepMs = 1_000): Promise<void> => {
    for (let spent = 0; spent < totalMs; spent += stepMs) {
      await clock.advance(stepMs);
      await settle();
    }
  };
  return { host, ferrets, api, warden, agenda, gitAccounts, state, clock, built, row, stored, advance };
}

const long = (length: number): string => 'x'.repeat(length);

describe('Warden lead notices use the real Mailbox without reviving', () => {
  test('a real durable ledger survives restart after the passive append but before its receipt returns', async () => {
    const home = await mkdtemp(join(tmpdir(), 'passive-warden-'));
    const open = () =>
      kernelState.createStatePort({
        home,
        pluginId: 'conversation',
        files: CONVERSATION_STATE,
        fs: kernelState.createNodeHostFs(),
      });
    const disk = open();
    const append = disk.append.bind(disk);
    let crash = true;
    disk.append = async (...args) => {
      const appended = await append(...args);
      if (crash) {
        crash = false;
        throw new Error('crashed after durable append, before receipt');
      }
      return appended;
    };
    const first = await conversation(undefined, disk);
    const request = { message: 'the durable passive report', sendId: 'durable-incident' };
    await first.warden().send(F1, { kind: 'warden', delivery: 'live-lead' }, request);
    expect(first.ferrets.typed).toEqual([]);
    await first.host.stop();
    const second = await conversation(undefined, open());
    try {
      expect(await second.warden().send(F1, { kind: 'warden', delivery: 'live-lead' }, request)).toMatchObject({
        ok: true,
        value: { fate: 'delivered' },
      });
      expect(
        (await new StateSendLedger(second.state, { now: () => START as Instant }).list(F1)).filter(
          row => row.sendId === request.sendId,
        ),
      ).toHaveLength(1);
      expect(second.ferrets.typed).toEqual([]);
      await second.api().send(F1, { kind: 'owner' }, { message: 'next requested work', sendId: 'next' });
      expect(second.ferrets.documents[0]?.document).toContain(request.message);
      // The row keeps the owner's own words; the Warden's text rides in its own daemon-authored field.
      const carried = await second.stored('next');
      expect(carried).toMatchObject({ message: 'next requested work', passiveNotices: [request.sendId] });
      expect(carried?.passiveBlock).toContain(request.message);
      expect(carried?.message).not.toContain(request.message);
    } finally {
      await second.host.stop();
      await rm(home, { recursive: true, force: true });
    }
  });

  test('a note of the Agenda is typed by nobody, passes over a command and stands under the next message', async () => {
    const w = await conversation();
    try {
      const note = (words: string, sendId: string) =>
        w.agenda().send(F1, { kind: 'agenda', delivery: 'with-next' }, { message: words, sendId });
      for (const [words, id] of [
        [AGENDA_NOTES.off, 'm1'],
        [AGENDA_NOTES.on, 'm2'],
        [AGENDA_NOTES.off, 'm3'],
      ] as const)
        expect(await note(words, id)).toMatchObject({ ok: true, value: { fate: 'delivered' } });
      expect(await note(AGENDA_NOTES.off, 'm3'), 'the same press again').toMatchObject({ ok: true });
      expect(w.ferrets.typed).toEqual([]);
      const typed = () => w.ferrets.documents.map(entry => entry.document).join('\n');
      await w.api().send(F1, { kind: 'owner' }, { message: '/model', sendId: 'command' });
      expect(typed()).toContain('/model');
      expect(typed()).not.toContain('Agenda is');
      await w.api().send(F1, { kind: 'owner' }, { message: 'and the next one', sendId: 'next' });
      expect(typed().split('Agenda is OFF for you.')).toHaveLength(2);
      expect(typed()).not.toContain('now ON');
      expect(await w.stored('next')).toMatchObject({ message: 'and the next one', passiveNotices: ['m1', 'm2', 'm3'] });
      await w.api().send(F1, { kind: 'owner' }, { message: 'one more', sendId: 'more' });
      expect(typed().split('Agenda is OFF for you.'), 'said once').toHaveLength(2);
      expect(
        await w.api().send(F1, { kind: 'agenda', delivery: 'with-next' }, { message: AGENDA_NOTES.off, sendId: 'm4' }),
        'nobody else may leave one',
      ).toMatchObject({ ok: false });
    } finally {
      await w.host.stop();
    }
  });

  test('the line about old drawings goes once, beside a switch of another part, and never a second time, by a program that started again either', async () => {
    const w = await conversation();
    try {
      const note = () =>
        w
          .agenda()
          .send(
            F1,
            { kind: 'agenda', delivery: 'with-next' },
            { message: DRAWING_NOTES.old, sendId: carriedNoteId('old-drawings', F1) },
          );
      // Each is what a program that just started holds: it remembers nothing of the one before it.
      const started = () =>
        new OldDrawings({
          tail: async () => [{ kind: 'message', role: 'assistant', text: '```mermaid\nA-->B\n```' }],
          leave: async () => (await note()).ok,
          warn: words => expect(words).toBe(''),
        });
      await started().look(F1);
      await w.agenda().send(F1, { kind: 'agenda', delivery: 'with-next' }, { message: AGENDA_NOTES.off, sendId: 'm1' });
      const typed = () => w.ferrets.documents.map(entry => entry.document).join('\n');
      await w.api().send(F1, { kind: 'owner' }, { message: 'the next one', sendId: 'next' });
      expect(typed()).toContain(DRAWING_NOTES.old);
      expect(typed()).toContain(AGENDA_NOTES.off);
      expect(await note(), 'left again').toMatchObject({ ok: true });
      await started().look(F1);
      await w.api().send(F1, { kind: 'owner' }, { message: 'one more', sendId: 'more' });
      expect(typed().split(DRAWING_NOTES.old)).toHaveLength(2);
    } finally {
      await w.host.stop();
    }
  });

  test('after an update each living ferret whose rules changed is told once, under its next message and never by a turn; a second change before that is the same one line', async () => {
    const changes: Record<string, string | undefined> = { f1: 'one' };
    const asked: string[] = [];
    const w = await conversation(ferrets => {
      ferrets.add({ id: F3, state: 'stopped' });
      ferrets.rosterWhole = true;
      Object.assign(ferrets, {
        tellChangedRules: async (ferret: FerretId, leave: (change: string) => Promise<boolean>) => {
          asked.push(ferret);
          const change = changes[ferret];
          if (change !== undefined) expect(await leave(change)).toBe(true);
          if (ferret === F2) throw new Error('unreadable');
        },
      });
    });
    try {
      await w.host.runJob('changed-rules');
      await w.host.runJob('changed-rules');
      changes.f1 = 'two';
      await w.host.runJob('changed-rules');
      expect(asked, 'the ended one is not looked at, and one that fails stops nobody').toEqual([
        F1,
        F2,
        F1,
        F2,
        F1,
        F2,
      ]);
      await w.advance(120_000, 30_000);
      expect([w.ferrets.typed, w.ferrets.documents], 'no turn').toEqual([[], []]);
      const typed = () => w.ferrets.documents.map(entry => entry.document).join('\n');
      await w.api().send(F1, { kind: 'owner' }, { message: '/compact', sendId: 'command' });
      await w.api().send(F2, { kind: 'owner' }, { message: 'hello', sendId: 'other' });
      expect(typed() + w.ferrets.typed.join('\n')).not.toContain(RULES_NOTES.changed);
      await w.api().send(F1, { kind: 'owner' }, { message: 'the next one', sendId: 'next' });
      await w.api().send(F1, { kind: 'owner' }, { message: 'one more', sendId: 'more' });
      expect(typed().split(RULES_NOTES.changed)).toHaveLength(2);
      expect((await w.row('next'))?.message, 'the words stay the sender’s').toBe('the next one');
    } finally {
      await w.host.stop();
    }
  });

  test('a start that has not read every ferret yet tells those that are there and looks again; each has its one line, and a record that can never be read keeps it from nobody', async () => {
    const told: string[] = [];
    let complete = false;
    const w = await conversation(ferrets => {
      const list = ferrets.list.bind(ferrets);
      Object.assign(ferrets, {
        list: async (query: Parameters<typeof list>[0]) =>
          (await list(query)).filter(({ id }) => complete || id !== F2),
        rosterComplete: async () => complete,
        tellChangedRules: async (ferret: FerretId, leave: (change: string) => Promise<boolean>) => {
          if (await leave('one')) told.push(ferret);
        },
      });
    });
    try {
      await expect(w.host.runJob('changed-rules')).rejects.toThrow('not every ferret is read yet');
      await w.advance(1_000, 1_000);
      expect(told).toEqual([F1]);
      complete = true;
      await w.host.runJob('changed-rules');
      expect(told).toEqual([F1, F1, F2]);
      for (const ferret of [F1, F2])
        await w.api().send(ferret, { kind: 'owner' }, { message: 'the next one', sendId: `next-${ferret}` });
      const typed = w.ferrets.documents.map(entry => entry.document).join('\n');
      expect(typed.split(RULES_NOTES.changed)).toHaveLength(3);
    } finally {
      await w.host.stop();
    }
  });

  test('ten ferrets at rest lose their Git account: no turn starts; each next message carries it once, beside a switch; back before that, it is never read', async () => {
    const ten = Array.from({ length: 10 }, (_, n) => ferretId(`t${String(n)}`));
    const w = await conversation(ferrets => {
      for (const id of ten) ferrets.add({ id, state: 'idle' });
    });
    try {
      const note = async (ferret: FerretId, message: string) =>
        expect(
          await w
            .gitAccounts()
            .send(ferret, { kind: 'git-accounts', delivery: 'with-next' }, { message, label: 'fyi' }),
        ).toMatchObject({ ok: true, value: { fate: 'delivered' } });
      for (const ferret of ten) await note(ferret, GIT_ACCOUNT_NOTES.gone);
      await w.advance(120_000, 30_000);
      expect([w.ferrets.typed, w.ferrets.documents]).toEqual([[], []]);
      const next = async (ferret: FerretId | undefined) => {
        if (ferret === undefined) throw new Error('setup');
        const before = w.ferrets.documents.length;
        await w.api().send(ferret, { kind: 'owner' }, { message: 'the next one' });
        return w.ferrets.documents
          .slice(before)
          .map(entry => entry.document)
          .join('\n');
      };
      await w
        .agenda()
        .send(
          ten[0] as FerretId,
          { kind: 'agenda', delivery: 'with-next' },
          { message: AGENDA_NOTES.off, sendId: 'm1' },
        );
      const first = await next(ten[0]);
      expect(first.split(GIT_ACCOUNT_NOTES.gone)).toHaveLength(2);
      expect(first).toContain(AGENDA_NOTES.off);
      expect(await next(ten[0])).not.toContain('From Ferretry');
      // In the chat it is no message of its own.
      expect((await w.api().sends(ten[1] as FerretId)).sends.every(isCarriedNoteSend)).toBe(true);
      await note(ten[1] as FerretId, GIT_ACCOUNT_NOTES.back);
      const second = await next(ten[1]);
      expect(second).toContain(GIT_ACCOUNT_NOTES.back);
      expect(second).not.toContain(GIT_ACCOUNT_NOTES.gone);
      // A second time is told again.
      await note(ten[1] as FerretId, GIT_ACCOUNT_NOTES.gone);
      expect(await next(ten[1])).toContain(GIT_ACCOUNT_NOTES.gone);
    } finally {
      await w.host.stop();
    }
  });

  test('turned off, stopped, turned on, started by a message: the line from before the stop is never told', async () => {
    const w = await conversation(ferrets => ferrets.add({ id: F3 }));
    try {
      const note = async (words: string, sendId: string) =>
        expect(
          await w.agenda().send(F3, { kind: 'agenda', delivery: 'with-next' }, { message: words, sendId }),
        ).toMatchObject({ ok: true, value: { fate: 'delivered' } });
      await note(AGENDA_NOTES.off, 'm1');
      w.ferrets.setState(F3, 'stopped');
      await note(AGENDA_NOTES.on, 'm2');
      expect(w.ferrets.resumed, 'a line starts nobody').toEqual([]);
      await w.api().send(F3, { kind: 'owner' }, { message: 'wake up', sendId: 'wake' });
      expect(w.ferrets.resumed.map(each => each.message)).toEqual(['wake up']);
      w.ferrets.setState(F3, 'idle');
      await w.api().send(F3, { kind: 'owner' }, { message: 'one more', sendId: 'more' });
      expect(await w.stored('more', 'f3')).toMatchObject({ passiveNotices: ['m1', 'm2'] });
      const typed = [...w.ferrets.typed, ...w.ferrets.documents.map(entry => entry.document)].join('\n');
      expect(typed).toContain(AGENDA_NOTES.on);
      expect(typed).not.toContain('Agenda is OFF');
    } finally {
      await w.host.stop();
    }
  });

  test('legacy accepted rows are uncertain rather than confirmed passive deliveries', async () => {
    const w = await conversation();
    await new StateSendLedger(w.state, { now: () => START as Instant }).accept(F1, {
      sendId: 'old',
      acceptedAt: START,
      acceptedTurn: 0,
      message: 'old courtesy',
      path: 'turn-file',
      fate: 'accepted',
    });
    expect(
      await w.warden().send(F1, { kind: 'warden', delivery: 'live-lead' }, { message: 'old courtesy', sendId: 'old' }),
    ).toMatchObject({ ok: false });
    expect(w.ferrets.typed).toEqual([]);
    await w.host.stop();
  });
  test('a stop while the Mailbox waits for the lifecycle lock is checked again under that lock', async () => {
    const w = await conversation();
    const exclusive = w.ferrets.exclusive.bind(w.ferrets);
    let entered = 0;
    w.ferrets.exclusive = async (ferret, work) => {
      entered++;
      await w.ferrets.stop(ferret, 'polite', 'done');
      return await exclusive(ferret, work);
    };
    const sent = await w
      .warden()
      .send(F1, { kind: 'warden', delivery: 'live-lead' }, { message: 'notice', sendId: 'live-lock-race' });
    expect(entered).toBe(1);
    expect(sent.ok).toBe(false);
    expect(w.ferrets.resumed).toEqual([]);
    expect(w.ferrets.typed).toEqual([]);
    await w.host.stop();
  });

  test('an idle or busy lead receives only a passive inbox receipt, read on its next independently requested turn', async () => {
    for (const state of ['idle', 'working'] as const) {
      const w = await conversation(f => {
        f.add({ id: F1, state, mode: 'auto' });
        f.busy = state === 'working';
      });
      const sent = await w
        .warden()
        .send(F1, { kind: 'warden', delivery: 'live-lead' }, { message: 'passive notice', sendId: 'passive' });
      expect(sent.ok).toBe(true);
      expect(w.ferrets.typed).toEqual([]);
      expect(w.ferrets.queued).toEqual([]);
      expect(w.ferrets.submitted).toEqual([]);
      expect(await w.stored('passive')).toMatchObject({ passive: true, fate: 'delivered' });
      await w.advance(60_000);
      expect(w.ferrets.typed).toEqual([]);
      expect(w.ferrets.resumed).toEqual([]);
      await w.host.stop();
    }
  });
  test('what a command printed is pointed at as an answer, idle or busy; with a notice under it, or any other letter, as before', async () => {
    const letter = `[ferretry] The owner allowed “run gh issue view 7”. It is done.\n\n${long(700)}`;
    const printed = 'tell:kernel:kernel.bypass:A1:done:printed';
    for (const busy of [false, true]) {
      const pointed = async (sendId: string, notice = false) => {
        const w = await conversation(f => {
          f.add({ id: F1, state: busy ? 'working' : 'idle', mode: 'auto' });
          f.busy = busy;
        });
        if (notice)
          await w
            .warden()
            .send(F1, { kind: 'warden', delivery: 'live-lead' }, { message: 'Look at your helper.', sendId: 'n1' });
        await w.api().send(F1, { kind: 'owner', feature: 'Asks' }, { message: letter, sendId });
        const typed = busy ? w.ferrets.queued.map(entry => entry.text) : w.ferrets.typed;
        const pointer = (answer: boolean): string =>
          busy
            ? queuedPayloadInstruction(w.ferrets.fileOf(sendId), answer)
            : turnInstruction(w.ferrets.turnFileOf(2), answer);
        await w.host.stop();
        expect(typed).toHaveLength(1);
        return typed[0] === pointer(true) ? 'answer' : typed[0] === pointer(false) ? 'task' : typed[0];
      };
      expect(await pointed(printed)).toBe('answer');
      expect(await pointed(`${printed}~2`)).toBe('answer');
      expect(await pointed('tell:kernel:kernel.bypass:A1:done')).toBe('task');
      expect(await pointed('deliver:an_a8e93694')).toBe('task');
      expect(await pointed(printed, true)).toBe('task');
    }
  });
  test('a person takes over after the initial read: no keys or deferred submit exist', async () => {
    const w = await conversation();
    const harness = w.ferrets.harness.bind(w.ferrets);
    w.ferrets.harness = async (...args) => {
      w.ferrets.typing = true;
      return await harness(...args);
    };
    const sent = await w
      .warden()
      .send(F1, { kind: 'warden', delivery: 'live-lead' }, { message: 'notice', sendId: 'late' });
    expect(sent.ok).toBe(false);
    await w.advance(60_000);
    expect(w.ferrets.typed).toEqual([]);
    await w.host.stop();
  });
  test('a stop after the snapshot and before delivery never resumes the lead', async () => {
    const w = await conversation();
    await w.ferrets.stop(F1, 'polite', 'done');
    const sent = await w
      .warden()
      .send(F1, { kind: 'warden', delivery: 'live-lead' }, { message: 'notice', sendId: 'live-stop' });
    expect(sent.ok).toBe(false);
    expect(w.ferrets.resumed).toEqual([]);
    expect(w.ferrets.typed).toEqual([]);
    await w.host.stop();
  });

  test('an interactive lead and a person typing are refused without a deferred send', async () => {
    for (const mode of ['interactive', 'auto'] as const) {
      const w = await conversation(f => {
        f.add({ id: F1, state: 'idle', mode });
        f.typing = true;
      });
      const sent = await w
        .warden()
        .send(F1, { kind: 'warden', delivery: 'live-lead' }, { message: 'notice', sendId: 'live-held' });
      expect(sent.ok).toBe(false);
      expect(w.ferrets.resumed).toEqual([]);
      expect(w.ferrets.typed).toEqual([]);
      await w.host.stop();
    }
  });

  test('retrying the incident id after a lost receipt types exactly once', async () => {
    const w = await conversation();
    for (let n = 0; n < 2; n++) {
      const sent = await w
        .warden()
        .send(F1, { kind: 'warden', delivery: 'live-lead' }, { message: 'notice', sendId: 'incident-id' });
      expect(sent.ok).toBe(true);
    }
    expect(w.ferrets.typed).toEqual([]);
    expect(await w.stored('incident-id')).toMatchObject({ passive: true, fate: 'delivered' });
    await w.host.stop();
  });
});

describe('BG-051 a direct send that today goes as a turn file writes the file and types its pointer', () => {
  test('BG-051 a 600-character send to a non-interactive ferret writes one turn document and types only the pointer', async () => {
    const { host, ferrets, api, row } = await conversation();
    const message = long(600);

    const sent = await api().send(F1, { kind: 'owner' }, { message, sendId: 's-600' });

    expect(sent).toMatchObject({ ok: true, value: { disposition: 'sent', fate: 'accepted' } });
    expect(ferrets.documents).toEqual([{ turn: 2, document: `${message}\n` }]);
    expect(ferrets.typed).toEqual([turnInstruction(ferrets.turnFileOf(2))]);
    expect(JSON.stringify(ferrets.typed)).not.toContain('xxxx');
    // The row names what the transcript will hold (the pointer), the words the owner sent, and the turn it started.
    expect(await row('s-600')).toMatchObject({ path: 'turn-file', message, turn: 2 });
    // The prompt landed: the markers the turn that just ended left are cleared.
    expect(ferrets.markersCleared).toBe(1);
    await host.stop();
  });

  test('BG-051 the 500/501 boundary for a non-interactive ferret: 500 characters are typed in full, 501 go by file', async () => {
    const { host, ferrets, api } = await conversation();

    await api().send(F1, { kind: 'owner' }, { message: long(500), sendId: 's-500' });
    await api().send(F1, { kind: 'owner' }, { message: long(501), sendId: 's-501' });

    expect(ferrets.typed).toEqual([long(500), turnInstruction(ferrets.turnFileOf(3))]);
    // Both are written (today's `deliver` writes the document on both transports).
    expect(ferrets.documents.map(entry => entry.turn)).toEqual([2, 3]);
    await host.stop();
  });

  test('BG-051 an interactive Claude ferret still gets a multi-line paste inline, under 2000 characters', async () => {
    const { host, ferrets, api, row } = await conversation(f => f.add({ id: F1, state: 'idle', mode: 'interactive' }));
    const message = `${long(700)}\n${long(700)}`;

    await api().send(F1, { kind: 'owner' }, { message, sendId: 's-paste' });

    expect(ferrets.typed).toEqual([message]);
    expect(await row('s-paste')).toMatchObject({ path: 'direct', turn: 2 });
    await host.stop();
  });

  test('BG-051 an interactive Claude ferret over 2000 characters goes by file', async () => {
    const { host, ferrets, api } = await conversation(f => f.add({ id: F1, state: 'idle', mode: 'interactive' }));

    await api().send(F1, { kind: 'owner' }, { message: `${long(1_100)}\n${long(1_100)}`, sendId: 's-over' });

    expect(ferrets.typed).toEqual([turnInstruction(ferrets.turnFileOf(2))]);
    await host.stop();
  });

  test('BG-051 every peer send to Codex goes by file, because the banner makes it more than one line', async () => {
    const { host, ferrets, api, row } = await conversation(f => f.add({ id: F1, state: 'idle', harness: 'codex' }));

    await api().send(
      F1,
      { kind: 'ferret', ferret: F2 },
      { message: 'FIXTURE short', sendId: 's-peer', label: 'blocker' },
    );

    expect(ferrets.documents).toHaveLength(1);
    expect(ferrets.documents[0]?.document).toContain('FIXTURE short');
    expect(ferrets.typed).toEqual([turnInstruction(ferrets.turnFileOf(2))]);
    expect(await row('s-peer')).toMatchObject({ path: 'turn-file', senderKind: 'agent', from: F2 });
    await host.stop();
  });

  test('BG-051 a send the owner’s words count once: the row accounts for its own turn document', async () => {
    const { host, api } = await conversation();
    const message = long(600);

    await api().send(F1, { kind: 'owner' }, { message, sendId: 's-words' });

    const words = await api().ownerWords(F1);
    expect(words).toMatchObject({ ok: true });
    expect(words.ok ? words.value.words : []).toEqual([message]);
    await host.stop();
  });

  test('BG-051 a pane at work is the queue’s: no turn is started, so no turn document is written', async () => {
    const { host, ferrets, api, row } = await conversation(f => {
      f.busy = true;
    });

    const sent = await api().send(F1, { kind: 'owner' }, { message: long(400), sendId: 's-busy' });

    expect(sent).toMatchObject({ ok: true, value: { disposition: 'queued', fate: 'queued' } });
    expect(ferrets.documents).toEqual([]);
    expect(ferrets.typed).toEqual([]);
    expect(ferrets.queued.map(entry => entry.text)).toEqual([long(400)]);
    expect(await row('s-busy')).toMatchObject({ path: 'native-inline', fate: 'queued' });
    expect(ferrets.markersCleared).toBe(0);
    await host.stop();
  });

  test('BG-051 a turn document that cannot be written types nothing and keeps no row, without quoting why', async () => {
    const { host, ferrets, api } = await conversation(f => {
      f.writer = 'failing';
    });

    const sent = await api().send(F1, { kind: 'owner' }, { message: long(600), sendId: 's-fails' });

    expect(sent.ok).toBe(false);
    expect(JSON.stringify(sent)).not.toContain('FIXTURE_SECRET');
    expect(ferrets.typed).toEqual([]);
    expect((await api().sends(F1)).sends).toEqual([]);
    await host.stop();
  });

  test('BG-051 a Ferrets with no writer types the message as it is (nothing to point at)', async () => {
    const { host, ferrets, api } = await conversation(f => {
      f.writer = 'absent';
    });

    await api().send(F1, { kind: 'owner' }, { message: long(600), sendId: 's-bare' });

    expect(ferrets.typed).toEqual([long(600)]);
    expect(ferrets.documents).toEqual([]);
    expect(ferrets.markersCleared).toBe(0);
    await host.stop();
  });
});

describe('BG-053 a send queued by file is ledgered native-file, with the pointer and the path', () => {
  test('BG-053 a message over 500 characters to a busy pane is written first, ledgered native-file and queued as its pointer', async () => {
    const { host, ferrets, api, row } = await conversation(f => {
      f.busy = true;
    });
    const message = long(1_500);

    const sent = await api().send(F1, { kind: 'owner' }, { message, sendId: 'send-q-1' });

    expect(sent).toMatchObject({ ok: true, value: { disposition: 'queued', fate: 'queued' } });
    const file = ferrets.fileOf('send-q-1');
    expect(ferrets.files).toEqual([{ sendId: 'send-q-1', payload: message }]);
    // Ferrets' queue is handed the one-line pointer, which it never turns into a file of its own.
    expect(ferrets.queued.map(entry => entry.text)).toEqual([queuedPayloadInstruction(file)]);
    const settled = await row('send-q-1');
    expect(settled).toMatchObject({ path: 'native-file', fate: 'queued', queueProof: 'pane' });
    // The wire row keeps the pointer and the path private (a client reads the words from the hand-off), as ever.
    expect(JSON.stringify(settled)).not.toContain(file);
    await host.stop();
  });

  test('BG-053 the ledger holds what the pane holds: matchText is the pointer and payloadFile is the path', async () => {
    const { host, ferrets, api, state } = await conversation(f => {
      f.busy = true;
    });

    await api().send(F1, { kind: 'owner' }, { message: long(1_500), sendId: 'send-q-2' });

    const [stored] = await new StateSendLedger(state, { now: () => START as Instant }).list(parseSessionId('f1'));
    expect(stored).toMatchObject({
      path: 'native-file',
      matchText: queuedPayloadInstruction(ferrets.fileOf('send-q-2')),
      payloadFile: ferrets.fileOf('send-q-2'),
      message: long(1_500),
    });
    await host.stop();
  });

  test('BG-053 500 characters are queued inline and 501 by file', async () => {
    const { host, ferrets, api, row } = await conversation(f => {
      f.busy = true;
    });

    await api().send(F1, { kind: 'owner' }, { message: long(500), sendId: 'send-at' });
    await api().send(F1, { kind: 'owner' }, { message: long(501), sendId: 'send-over' });

    expect(ferrets.queued.map(entry => entry.text)).toEqual([
      long(500),
      queuedPayloadInstruction(ferrets.fileOf('send-over')),
    ]);
    expect((await row('send-at'))?.path).toBe('native-inline');
    expect((await row('send-over'))?.path).toBe('native-file');
    await host.stop();
  });

  test('BG-053 a file that cannot be written types nothing: the message waits on busy and goes by file once the disk allows', async () => {
    const { host, ferrets, api, advance } = await conversation(f => {
      f.busy = true;
      f.queueFile = 'failing';
    });

    const sent = await api().send(F1, { kind: 'owner' }, { message: long(1_500), sendId: 'send-q-3' });

    // Nothing could be typed (the pane is busy and the queue cannot take the file): the message waits in the mailbox.
    expect(sent).toMatchObject({ ok: true, value: { disposition: 'queued', waitReason: 'busy' } });
    expect(JSON.stringify(sent)).not.toContain('FIXTURE_SECRET');
    expect(ferrets.queued).toEqual([]);
    // The row was taken back (nothing was typed); the mailbox hands it over again, under the same id, once the disk allows.
    expect((await api().sends(F1)).sends).toMatchObject([{ sendId: 'send-q-3', withdrawn: true }]);
    ferrets.queueFile = 'offered';
    await advance(65_000, 5_000);
    expect((await api().sends(F1)).sends).toMatchObject([{ sendId: 'send-q-3', fate: 'queued' }]);
    expect(ferrets.queued.map(entry => entry.text)).toEqual([queuedPayloadInstruction(ferrets.fileOf('send-q-3'))]);
    await host.stop();
  });

  test('a long answer on an item goes to a ferret at work at once, once, and is proved by its pointer; a second hand-over types nothing', async () => {
    for (const sendId of ['deliver:an_a8e93694', 'deliver:an_a8e93694~2', 'more:agd_1/0b5e-81']) {
      const { host, ferrets, api, stored, advance } = await conversation(f => {
        f.busy = true;
        f.fileOf = id => `/state/channel/queued-${queuedMessageName(id)}.md`;
      });
      const words = 'FIXTURE answered\n1. fern\n2. rose\n3. moss\n4. ivy\n5. sage';
      await api().send(F1, { kind: 'owner' }, { message: words, sendId });

      const pointer = queuedPayloadInstruction(ferrets.fileOf(sendId));
      expect(parseHandoffPointer(pointer)).toMatchObject({ kind: 'queued', sendId });
      expect(ferrets.files).toEqual([{ sendId, payload: words }]);
      expect(ferrets.queued.map(entry => entry.text)).toEqual([pointer]);
      await api().send(F1, { kind: 'owner' }, { message: words, sendId });
      expect(ferrets.queued).toHaveLength(1);

      ferrets.transcript = [userEntry(pointer)];
      await advance(3_000);
      expect(await stored(sendId)).toMatchObject({ fate: 'delivered', path: 'native-file' });
      // The queue looks again each minute at what it holds; the ferret comes to rest.
      ferrets.busy = false;
      await advance(130_000, 5_000);
      expect(ferrets.queued).toHaveLength(1);
      expect(ferrets.typed).toEqual([]);
      expect(ferrets.documents).toEqual([]);
      await host.stop();
    }
  });

  test('BG-053 a Ferrets with no queued-file writer leaves the file to its own queue, ledgered inline as before', async () => {
    const { host, ferrets, api, row } = await conversation(f => {
      f.busy = true;
      f.writer = 'absent';
    });

    await api().send(F1, { kind: 'owner' }, { message: long(1_500), sendId: 'send-q-4' });

    expect(ferrets.queued).toEqual([{ text: long(1_500), options: { sendId: 'send-q-4' } }]);
    expect((await row('send-q-4'))?.path).toBe('native-inline');
    await host.stop();
  });

  test('BG-053 a pointer queued after the pane turned busy mid-send re-names the row: native-inline for a short message', async () => {
    // The look saw a free pane and wrote the turn document; the delivery then met a busy one.
    const { host, ferrets, api, row } = await conversation();
    const real = ferrets.harness.bind(ferrets);
    ferrets.harness = async ferret => {
      const harness = await real(ferret);
      return harness === undefined
        ? undefined
        : {
            ...harness,
            deliver: async () => err({ refused: 'not_ready' as const, why: 'busy' as const }),
          };
    };

    // A tab keeps a short message off the direct road (it is written as a turn document), as 600 characters did before the
    // queue's limit came down to the 500 of the direct road.
    const short = 'FIXTURE a\tshort line';
    await api().send(F1, { kind: 'owner' }, { message: short, sendId: 'send-race' });

    expect(ferrets.documents).toHaveLength(1);
    expect(ferrets.queued.map(entry => entry.text)).toEqual([short]);
    expect(await row('send-race')).toMatchObject({ path: 'native-inline', turn: 2 });
    await host.stop();
  });
});

describe('BG-052 only proof moves a fate', () => {
  test('BG-052 a delivered send settles delivered on the transcript’s proof', async () => {
    const { host, ferrets, api, stored, advance } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE hello', sendId: 's-ok' });
    expect((await stored('s-ok'))?.fate).toBe('accepted');

    ferrets.transcript = [userEntry('FIXTURE hello')];
    await advance(3_000);

    expect(await stored('s-ok')).toMatchObject({ fate: 'delivered' });
    await host.stop();
  });

  test('BG-052 a send by file settles delivered on the pointer the transcript records', async () => {
    const { host, ferrets, api, stored, advance } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: long(600), sendId: 's-file-ok' });

    ferrets.transcript = [userEntry(turnInstruction(ferrets.turnFileOf(2)))];
    await advance(3_000);

    expect(await stored('s-file-ok')).toMatchObject({ fate: 'delivered', path: 'turn-file' });
    await host.stop();
  });

  test('BG-052 a never-proved send is typed again once, proven absent, and settles timed_out at its deadline', async () => {
    const { host, ferrets, api, stored, advance } = await conversation();
    ferrets.transcript = [otherEntry];
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE lost', sendId: 's-lost' });
    expect(ferrets.typed).toEqual(['FIXTURE lost']);

    // Before its deadline (a person's send: one minute) nothing is claimed.
    await advance(30_000, 5_000);
    expect((await stored('s-lost'))?.fate).toBe('accepted');

    await advance(150_000, 5_000);

    expect(await stored('s-lost')).toMatchObject({ fate: 'timed_out', unaccountedReason: 'not_delivered' });
    // Proven absent from the transcript, the queue and the composer: typed again under the same id, once, bounded.
    expect(ferrets.typed).toEqual(['FIXTURE lost', 'FIXTURE lost']);
    await host.stop();
  });

  test('BG-052 a send the transcript cannot be read for is unconfirmed, never retyped', async () => {
    const { host, ferrets, api, stored, advance } = await conversation();
    ferrets.transcript = [];
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE unread', sendId: 's-unread' });

    await advance(150_000, 5_000);

    expect(await stored('s-unread')).toMatchObject({ fate: 'unaccounted', unaccountedReason: 'transcript_unbound' });
    expect(ferrets.typed).toEqual(['FIXTURE unread']);
    await host.stop();
  });

  test('BG-052 a held send settles delivered when the transcript shows the agent took it at the turn’s end', async () => {
    const { host, ferrets, api, stored, advance } = await conversation(f => {
      f.busy = true;
    });
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE queued words', sendId: 's-held' });
    expect((await stored('s-held'))?.fate).toBe('queued');

    ferrets.transcript = [userEntry('FIXTURE queued words')];
    await advance(3_000);

    expect((await stored('s-held'))?.fate).toBe('delivered');
    await host.stop();
  });

  test('BG-052 a queue left outcome stays accepted until the transcript proves it', async () => {
    const { host, ferrets, api, stored, advance } = await conversation(f => {
      f.busy = true;
    });
    const real = ferrets.harness.bind(ferrets);
    ferrets.harness = async ferret => {
      const harness = await real(ferret);
      return harness === undefined ? undefined : { ...harness, queue: async () => ok('left' as const) };
    };
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE left words', sendId: 's-left' });
    expect((await stored('s-left'))?.fate).toBe('accepted');

    ferrets.transcript = [userEntry('FIXTURE left words')];
    await advance(3_000);

    expect((await stored('s-left'))?.fate).toBe('delivered');
    await host.stop();
  });

  test('BG-052 a queued-by-file row is proved delivered by the pointer the harness records', async () => {
    const { host, ferrets, api, stored, advance } = await conversation(f => {
      f.busy = true;
    });
    await api().send(F1, { kind: 'owner' }, { message: long(1_500), sendId: 'send-q-9' });

    ferrets.transcript = [userEntry(queuedPayloadInstruction(ferrets.fileOf('send-q-9')))];
    await advance(3_000);

    expect(await stored('send-q-9')).toMatchObject({ fate: 'delivered', path: 'native-file' });
    await host.stop();
  });

  test('BG-052 a queued-by-file row is NOT proved by the full text: the pane held the pointer', async () => {
    const { host, ferrets, api, stored, advance } = await conversation(f => {
      f.busy = true;
    });
    await api().send(F1, { kind: 'owner' }, { message: long(1_500), sendId: 'send-q-10' });

    ferrets.transcript = [userEntry(long(1_500))];
    await advance(3_000);

    expect((await stored('send-q-10'))?.fate).not.toBe('delivered');
    await host.stop();
  });

  test('BG-052 a daemon that restarted with a send in flight re-derives it from the transcript at boot', async () => {
    const first = await conversation();
    await first.api().send(F1, { kind: 'owner' }, { message: 'FIXTURE across restart', sendId: 's-restart' });
    await first.host.stop();

    const second = await conversation(f => {
      f.transcript = [userEntry('FIXTURE across restart')];
    }, first.state);
    await second.advance(1_000);

    expect((await second.stored('s-restart'))?.fate).toBe('delivered');
    await second.host.stop();
  });

  test('BG-052 a turn boundary asks for a look at a ferret with sends open, without waiting for a deadline', async () => {
    const { host, ferrets, api, stored, built } = await conversation(f => {
      f.busy = true;
    });
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE boundary', sendId: 's-boundary' });
    ferrets.transcript = [userEntry('FIXTURE boundary')];

    fireChanged(built, { ferret: F1, state: 'idle', previous: 'working', change: 'state' });
    await settle();

    expect((await stored('s-boundary'))?.fate).toBe('delivered');
    await host.stop();
  });

  test('BG-052 a ferret going to work is no boundary: nothing is looked at, so a proof already in the transcript waits for a look', async () => {
    const { host, ferrets, api, stored, built } = await conversation(f => {
      f.busy = true;
    });
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE going to work', sendId: 's-working' });
    ferrets.transcript = [userEntry('FIXTURE going to work')];

    fireChanged(built, { ferret: F1, state: 'working', previous: 'idle', change: 'state' });
    await settle();

    expect((await stored('s-working'))?.fate).toBe('queued');
    await host.stop();
  });

  test('BG-052 reading a send’s row asks for a bounded look first', async () => {
    const { host, ferrets, api, row } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE read', sendId: 's-read' });
    ferrets.transcript = [userEntry('FIXTURE read')];

    // No deadline has passed and no timer has run: the read itself is the look that proves it, so the FIRST read says so.
    expect((await api().sendRecord(F1, 's-read'))?.fate).toBe('delivered');
    expect((await row('s-read'))?.fate).toBe('delivered');
    await host.stop();
  });
});

describe('BG-052 / BG-053 what a look cannot prove, it does not claim', () => {
  test('BG-053 a queued-by-file send left typed in the composer is unconfirmed on the native-file path, never typed again', async () => {
    const { host, ferrets, api, row, state } = await conversation(f => {
      f.busy = true;
    });
    const real = ferrets.harness.bind(ferrets);
    ferrets.harness = async ferret => {
      const harness = await real(ferret);
      // The pointer stays in the composer, and the pane shows it there (a tracker look that did not see it would clear the mark).
      return harness === undefined
        ? undefined
        : { ...harness, queue: async () => ok('typed' as const), heldAt: async () => ok('composer' as const) };
    };

    const sent = await api().send(F1, { kind: 'owner' }, { message: long(1_500), sendId: 'send-q-stuck' });

    expect(sent).toMatchObject({ ok: false, error: { code: 'send_unconfirmed' } });
    expect(await row('send-q-stuck')).toMatchObject({
      fate: 'unaccounted',
      unaccountedReason: 'landing_unconfirmed',
      path: 'native-file',
    });
    // The stranded-pointer guard reads the ledger's own fields: the pointer is typed and not sent, and names the file.
    const [stored] = await new StateSendLedger(state, { now: () => START as Instant }).list(parseSessionId('f1'));
    expect(stored).toMatchObject({
      typedNotSent: true,
      payloadFile: ferrets.fileOf('send-q-stuck'),
      matchText: queuedPayloadInstruction(ferrets.fileOf('send-q-stuck')),
    });
    await host.stop();
  });

  test('BG-052 a ferret the harness no longer knows leaves the transcript unreadable: unconfirmed, never retyped', async () => {
    const { host, ferrets, api, stored, advance } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE gone', sendId: 's-gone' });
    ferrets.harness = async () => undefined;

    await advance(150_000, 5_000);

    expect(await stored('s-gone')).toMatchObject({ fate: 'unaccounted' });
    expect(ferrets.typed).toEqual(['FIXTURE gone']);
    await host.stop();
  });

  test('B13 a peer send that is never proved settles timed_out, and its sender is told once, in its own session', async () => {
    const { host, ferrets, api, stored, advance } = await conversation();
    ferrets.transcript = [otherEntry];
    await api().send(F1, { kind: 'ferret', ferret: F2 }, { message: 'FIXTURE peer lost', sendId: 's-peer-lost' });
    ferrets.typed.length = 0;

    await advance(200_000, 5_000);

    expect(await stored('s-peer-lost')).toMatchObject({ fate: 'timed_out', senderKind: 'agent', attempt: 2 });
    // ONE daemon-authored notice, typed into the SENDER's pane (f2), under an id derived from the failed send.
    const noticeId = 'send-failed:f1:s-peer-lost';
    const told = ferrets.typed.filter(text => text.startsWith('Ferretry returned your message to f1'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('send s-peer-lost');
    expect(told[0]).toContain('not read by f1');
    expect(told[0]).toContain('Returned message:');
    expect(told[0]).toContain('FIXTURE peer lost');
    expect(await stored(noticeId, 'f2')).toMatchObject({
      senderKind: 'daemon',
      by: { kind: 'ferretry', feature: 'Delivery' },
    });
    expect((await stored(noticeId, 'f2'))?.from).toBeUndefined();
    // The log still carries ids and the fate only, never a word of the message.
    expect(JSON.stringify(host.logs)).not.toContain('FIXTURE peer lost');
    await host.stop();
  });

  test('a peer send told as lost that arrived after all: its sender hears that once, and nothing is typed again', async () => {
    const { host, ferrets, api, row, stored, advance } = await conversation();
    ferrets.transcript = [otherEntry];
    await api().send(F1, { kind: 'ferret', ferret: F2 }, { message: 'FIXTURE peer late', sendId: 's-peer-late' });
    await advance(200_000, 5_000);
    const lost = await stored('s-peer-late');
    expect(lost).toMatchObject({ fate: 'timed_out', attempt: 2 });
    const typedBefore = ferrets.typed.filter(text => text.includes('FIXTURE peer late')).length;

    ferrets.transcript = [
      otherEntry,
      { id: 'late', role: 'user', at: lost?.attemptAt as Instant, text: lost?.matchText ?? lost?.message ?? '' },
    ];
    // A settled send has no timer of its own: the next look at this ferret (a read of its sends, a send to it, a boot) finds it.
    await row('s-peer-late');
    await row('s-peer-late');
    await advance(3_000);

    expect(await stored('s-peer-late')).toMatchObject({ fate: 'delivered' });
    const told = ferrets.typed.filter(text => text.includes('did arrive'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('Your message to f1 (send s-peer-late) did arrive');
    expect(told[0]).not.toContain('FIXTURE peer late');
    expect(await stored('send-arrived:f1:s-peer-late', 'f2')).toMatchObject({ senderKind: 'daemon' });
    expect(ferrets.typed.filter(text => text.includes('FIXTURE peer late'))).toHaveLength(typedBefore);
    await host.stop();
  });

  test('B13 returned words are masked after settlement while the original ledger words are kept', async () => {
    const secret = 'FIXTURE_RETURN_SECRET';
    const { host, ferrets, api, stored, advance } = await conversation(undefined, undefined, [secret]);
    try {
      ferrets.transcript = [otherEntry];
      await api().send(
        F1,
        { kind: 'ferret', ferret: F2 },
        {
          message: `FIXTURE peer lost ${secret}`,
          sendId: 's-peer-masked',
        },
      );
      await advance(200_000, 5_000);
      const told = ferrets.typed.filter(text => text.startsWith('Ferretry returned your message to f1'));
      expect(told).toHaveLength(1);
      expect(told[0]).toContain('FIXTURE peer lost');
      expect(told[0]).not.toContain(secret);
      const original = ferrets.typed[0];
      expect(original).toContain(secret);
      const after = await stored('s-peer-masked');
      expect(after?.message).toContain(secret);
      expect(after?.message).toBe(original);
      expect(after?.matchText).toBe(original);
      expect(JSON.stringify(host.logs)).not.toContain(secret);
    } finally {
      await host.stop();
    }
  });

  test('B13 a notice that cannot be delivered ends there: it is never itself notified, and never typed twice', async () => {
    const { host, ferrets, api, advance } = await conversation();
    ferrets.transcript = [otherEntry];
    await api().send(F1, { kind: 'ferret', ferret: F2 }, { message: 'FIXTURE peer lost', sendId: 's-peer-lost' });
    ferrets.typed.length = 0;
    // The sender's pane takes nothing: its notice stays unproved forever.
    ferrets.busy = true;
    ferrets.queued.length = 0;

    await advance(400_000, 5_000);

    // No notice about a notice: nothing is ever addressed to f1 about the f2 notice, and f2 holds one notice id only.
    expect(ferrets.typed).toEqual([]);
    const notices = ferrets.queued.filter(entry => entry.text.includes('s-peer-lost'));
    expect(notices.length).toBeLessThanOrEqual(1);
    expect(ferrets.queued.some(entry => entry.text.includes('send-failed'))).toBe(false);
    await host.stop();
  });
});

describe('BG-052 fy send --wait returns when the fate settles', () => {
  const status = (host: Awaited<ReturnType<typeof conversation>>['host'], sendId: string, query = 'waitMs=30000') =>
    host.request('GET', `/v1/ferrets/f1/sends/${sendId}`, {
      as: owner(),
      query: Object.fromEntries(new URLSearchParams(query)),
    });

  test('BG-052 a status read with waitMs is held open, and answers the moment the send is proved delivered', async () => {
    const { host, ferrets, api, advance } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE wait', sendId: 's-wait' });

    let answered: Awaited<ReturnType<typeof status>> | undefined;
    const waiting = status(host, 's-wait').then(response => (answered = response));
    await settle();
    expect(answered).toBeUndefined();
    ferrets.transcript = [userEntry('FIXTURE wait')];
    await advance(4_000);
    await waiting;

    expect(answered?.status).toBe(200);
    expect(answered?.json()).toMatchObject({ sendId: 's-wait', fate: 'delivered' });
    await host.stop();
  });

  test('BG-052 a send already settled is answered at once, and a read without waitMs is never held', async () => {
    const { host, ferrets, api, advance } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE done', sendId: 's-done' });
    ferrets.transcript = [userEntry('FIXTURE done')];
    await advance(3_000);

    expect((await status(host, 's-done')).json()).toMatchObject({ fate: 'delivered' });
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE open', sendId: 's-open' });
    expect((await status(host, 's-open', '')).json()).toMatchObject({ sendId: 's-open', fate: 'accepted' });
    await host.stop();
  });

  test('BG-052 a wait ends at its bound with the row as it stands, and a send with no row is not found', async () => {
    const { host, ferrets, api, advance } = await conversation();
    ferrets.transcript = [otherEntry];
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE slow', sendId: 's-slow' });

    const waiting = status(host, 's-slow', 'waitMs=3000');
    await advance(4_000);
    expect((await waiting).json()).toMatchObject({ sendId: 's-slow', fate: 'accepted' });

    // A send that is no row and no queued message is 404 at once: the clock has not moved and nothing is parked.
    expect((await status(host, 's-none', 'waitMs=2000')).status).toBe(404);
    await host.stop();
  });

  test('BG-052 one waiter per caller and send: a second read ends the first, which answers the row as it stands', async () => {
    const { host, ferrets, api, advance } = await conversation();
    ferrets.transcript = [otherEntry];
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE twice', sendId: 's-twice' });

    const first = status(host, 's-twice');
    await settle();
    const second = status(host, 's-twice');
    await settle();

    expect((await first).json()).toMatchObject({ sendId: 's-twice', fate: 'accepted' });
    ferrets.transcript = [userEntry('FIXTURE twice')];
    await advance(4_000);
    expect((await second).json()).toMatchObject({ fate: 'delivered' });
    await host.stop();
  });

  test('BG-052 a waiter ends when the daemon stops', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.transcript = [otherEntry];
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE stop', sendId: 's-stop' });

    const waiting = status(host, 's-stop');
    await settle();
    await host.stop();

    expect((await waiting).json()).toMatchObject({ sendId: 's-stop', fate: 'accepted' });
  });

  test('BG-052 waitMs is a whole number from 1 to 30000, and no other parameter is accepted', async () => {
    const { host, api } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE bad', sendId: 's-bad' });

    for (const query of ['waitMs=0', 'waitMs=30001', 'waitMs=abc', 'waitMs=1.5', 'wait=5'])
      expect((await status(host, 's-bad', query)).status).toBe(400);
    await host.stop();
  });
});

describe('M2 the --wait long-poll holds a bounded number of waiters', () => {
  const status = (
    host: Awaited<ReturnType<typeof conversation>>['host'],
    sendId: string,
    as: ReturnType<typeof owner> = owner(),
  ) => host.request('GET', `/v1/ferrets/f1/sends/${sendId}`, { as, query: { waitMs: '30000' } });

  test('M2 an unknown send id with waitMs is 404 at once, with the clock where it was and nothing parked', async () => {
    const { host, clock } = await conversation();
    const before = clock.nowMs();

    const answers = await Promise.all(Array.from({ length: 200 }, (_, index) => status(host, `s-bogus-${index}`)));

    expect(answers.every(answer => answer.status === 404)).toBe(true);
    expect(clock.nowMs()).toBe(before);
    await host.stop();
  });

  test('M2 one caller waits on at most eight sends: the ninth is refused with a sentence, and a repeat of one of the eight is not a ninth', async () => {
    const { host, ferrets, api } = await conversation();
    ferrets.transcript = [otherEntry];
    for (let index = 0; index < 9; index += 1)
      await api().send(F1, { kind: 'owner' }, { message: `FIXTURE cap ${index}`, sendId: `s-cap-${index}` });
    const held = Array.from({ length: 8 }, (_, index) => status(host, `s-cap-${index}`));
    await settle();

    const refused = await status(host, 's-cap-8');
    expect(refused.status).toBe(429);
    expect(JSON.stringify(refused.json())).toContain('too_many_waiters');
    expect(JSON.stringify(refused.json())).toContain('too many sends are being waited on');
    // The same pair again takes the first one's place: it ends that one (answering the row as it stands) and is no ninth.
    const again = status(host, 's-cap-0');
    await settle();
    expect((await held[0])?.json()).toMatchObject({ sendId: 's-cap-0', fate: 'accepted' });

    await host.stop();
    expect((await again).json()).toMatchObject({ sendId: 's-cap-0' });
    for (const answer of held.slice(1)) expect((await answer).status).toBe(200);
  });

  test('M2 this daemon holds at most sixty-four waiters in all, whoever asks: the sixty-fifth is refused', async () => {
    const { host, ferrets, api, built } = await conversation();
    ferrets.transcript = [otherEntry];
    for (let index = 0; index < 8; index += 1)
      await api().send(F1, { kind: 'owner' }, { message: `FIXTURE total ${index}`, sendId: `s-total-${index}` });
    // The test host gives every caller one actor, so the route is called with a call of its own: a ferret's credential each.
    const route = built.mailbox?.routes?.['GET /v1/ferrets/:ferretId/sends/:sendId'];
    if (route === undefined) throw new Error('the send status route is not mounted');
    const as = (caller: number, sendId: string) =>
      route({
        credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: `w${caller}` },
        request: { query: new Map([['waitMs', ['30000']]]) },
        params: new Map([
          ['ferretId', 'f1'],
          ['sendId', sendId],
        ]),
      } as never);
    const held = [];
    for (let caller = 0; caller < 8; caller += 1)
      for (let index = 0; index < 8; index += 1) held.push(as(caller, `s-total-${index}`));
    // Sixty-four reads each ask the ledger and the queue before they park: give them all the time they need.
    for (let round = 0; round < 12; round += 1) await settle();

    await expect(as(8, 's-total-0')).rejects.toMatchObject({ status: 429, code: 'too_many_waiters' });

    await host.stop();
    for (const answer of held) expect((await answer).status).toBe(200);
  });
});

describe('M1 the Enter that starts a turn clears the markers, through Ferrets', () => {
  test('M1 Enter on a send that went by file answers ok, presses the key for its pointer and clears the markers again', async () => {
    const { host, ferrets, api, warden } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: long(600), sendId: 's-enter' });
    const pointer = turnInstruction(ferrets.turnFileOf(2));
    ferrets.draft = pointer;
    const before = ferrets.markersCleared;

    const entered = await warden().enterSend(F1, 's-enter');

    expect(entered).toMatchObject({ ok: true, value: { sendId: 's-enter' } });
    expect(ferrets.submitted).toEqual([pointer]);
    expect(ferrets.markersCleared).toBe(before + 1);
    await host.stop();
  });

  test('M1 the Warden’s re-submit of the same kind of row answers submitted, and clears the markers', async () => {
    const { host, ferrets, api, warden } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: long(600), sendId: 's-stuck' });
    ferrets.draft = turnInstruction(ferrets.turnFileOf(2));
    const before = ferrets.markersCleared;

    const pressed = await warden().resubmitStuck?.(F1, { kind: 'warden' }, 's-stuck');

    expect(pressed).toEqual({ ok: true, value: 'submitted' });
    expect(ferrets.markersCleared).toBe(before + 1);
    await host.stop();
  });

  test('M1 only the Warden presses a stuck send’s Enter', async () => {
    const { host, ferrets, api } = await conversation();
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE stuck', sendId: 's-not-yours' });

    const refused = await api().resubmitStuck?.(F1, { kind: 'owner' }, 's-not-yours');

    expect(refused).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(ferrets.submitted).toEqual([]);
    await host.stop();
  });
});

describe('M3 a send to a stopped ferret revives it and carries the message', () => {
  const stopped = (f: SendFerrets) => f.add({ id: F3, state: 'stopped' });
  const rowOf = async (
    api: () => { sends(ferret: FerretId): Promise<{ sends: readonly { sendId: string }[] }> },
    id: string,
  ) => (await api().sends(F3)).sends.find(entry => entry.sendId === id);

  test('M3 a send to a stopped ferret revives it with the message, ledgers it as a revive and types nothing itself', async () => {
    const { host, ferrets, api, stored } = await conversation(stopped);

    const sent = await api().send(F3, { kind: 'owner' }, { message: 'FIXTURE wake up', sendId: 's-revive' });

    expect(sent).toMatchObject({ ok: true, value: { disposition: 'revived', sendId: 's-revive', fate: 'accepted' } });
    expect(ferrets.resumed).toEqual([{ ferret: F3, message: 'FIXTURE wake up', origin: PERSON_ORIGIN }]);
    expect(ferrets.typed).toEqual([]);
    // The row looks for what the relaunch typed (the pointer to the numbered document), and the turn it carried.
    expect(await stored('s-revive', 'f3')).toMatchObject({
      path: 'revive',
      message: 'FIXTURE wake up',
      matchText: turnInstruction(ferrets.turnFileOf(5)),
      turn: 5,
    });
    await host.stop();
  });

  test('M3 the tracker settles a revived send on the pointer the transcript records', async () => {
    const { host, ferrets, api, stored, advance } = await conversation(stopped);
    await api().send(F3, { kind: 'owner' }, { message: 'FIXTURE revived words', sendId: 's-revive-ok' });
    expect((await stored('s-revive-ok', 'f3'))?.fate).toBe('accepted');

    ferrets.transcript = [userEntry(turnInstruction(ferrets.turnFileOf(5)))];
    await advance(3_000);

    expect(await stored('s-revive-ok', 'f3')).toMatchObject({ fate: 'delivered', path: 'revive' });
    await host.stop();
  });

  test('M3 a repeat of a revive-carried send is one message: the ferret is not revived twice', async () => {
    const { host, ferrets, api } = await conversation(stopped);
    await api().send(F3, { kind: 'owner' }, { message: 'FIXTURE once', sendId: 's-revive-twice' });

    const again = await api().send(F3, { kind: 'owner' }, { message: 'FIXTURE once', sendId: 's-revive-twice' });

    expect(again).toMatchObject({ ok: true, value: { disposition: 'revived', sendId: 's-revive-twice' } });
    expect(ferrets.resumed).toHaveLength(1);
    await host.stop();
  });

  test('M3 two requests for one id at the same moment revive once', async () => {
    const { host, ferrets, api } = await conversation(stopped);

    const both = await Promise.all([
      api().send(F3, { kind: 'owner' }, { message: 'FIXTURE race', sendId: 's-revive-race' }),
      api().send(F3, { kind: 'owner' }, { message: 'FIXTURE race', sendId: 's-revive-race' }),
    ]);

    expect(both.every(answer => answer.ok)).toBe(true);
    expect(ferrets.resumed).toHaveLength(1);
    await host.stop();
  });

  test('M3 a relaunch Ferrets refuses types nothing, says why, and takes the row back so the id starts over', async () => {
    const { host, ferrets, api } = await conversation(f => {
      stopped(f);
      f.resumeAs = 'refuses';
    });

    const sent = await api().send(F3, { kind: 'owner' }, { message: 'FIXTURE refused', sendId: 's-revive-no' });

    expect(sent).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect(JSON.stringify(sent)).toContain('no runtime is free to relaunch it');
    expect(await rowOf(api, 's-revive-no')).toMatchObject({ withdrawn: true });
    ferrets.resumeAs = 'carries';
    // The failed message keeps its id (the mailbox is a record: the same id twice is one message); a fresh id starts over.
    const again = await api().send(F3, { kind: 'owner' }, { message: 'FIXTURE refused', sendId: 's-revive-no-2' });
    expect(again).toMatchObject({ ok: true, value: { disposition: 'revived' } });
    await host.stop();
  });

  test('M3 a resume that carried nothing (the ferret came up first) is not a send: the row is taken back', async () => {
    const { host, api } = await conversation(f => {
      stopped(f);
      f.resumeAs = 'nothing';
    });

    const sent = await api().send(F3, { kind: 'owner' }, { message: 'FIXTURE nothing', sendId: 's-revive-none' });

    expect(sent).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect(JSON.stringify(sent)).toContain('Send it again');
    expect(await rowOf(api, 's-revive-none')).toMatchObject({ withdrawn: true });
    await host.stop();
  });

  test('M3 a resume that throws is the same refusal, without quoting why', async () => {
    const { host, api } = await conversation(f => {
      stopped(f);
      f.resumeAs = 'throws';
    });

    const sent = await api().send(F3, { kind: 'owner' }, { message: 'FIXTURE throws', sendId: 's-revive-boom' });

    expect(sent.ok).toBe(false);
    expect(JSON.stringify(sent)).not.toContain('FIXTURE_SECRET');
    expect(await rowOf(api, 's-revive-boom')).toMatchObject({ withdrawn: true });
    await host.stop();
  });

  test('M3 "Commit it" pressed on an item: the answer is delivered as the owner\'s send, so a finished (stopped) ferret wakes with it', async () => {
    const { host, ferrets, api } = await conversation(stopped);

    await askDeliveryOf(api()).send(F3, 'FIXTURE [answer] Commit it', 'deliver:A1-answer');

    expect(ferrets.resumed).toEqual([{ ferret: F3, message: 'FIXTURE [answer] Commit it', origin: PERSON_ORIGIN }]);
    expect(ferrets.typed).toEqual([]);
    await host.stop();
  });

  test('M3 the Warden’s send to a stopped ferret never revives it: a stop stays stopped, and nothing is typed', async () => {
    const { host, ferrets, warden } = await conversation(stopped);

    const sent = await warden().send(
      F3,
      { kind: 'warden' },
      { message: 'FIXTURE warden wake', sendId: 's-revive-warden' },
    );

    expect(sent).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect(JSON.stringify(sent)).toContain('never revives it');
    expect(ferrets.resumed).toEqual([]);
    expect(ferrets.typed).toEqual([]);
    await host.stop();
  });

  test('M3 a peer’s send to a stopped ferret never revives it: it goes back to the peer, saying the ferret is stopped', async () => {
    const { host, ferrets, api } = await conversation(stopped);

    const sent = await api().send(
      F3,
      { kind: 'ferret', ferret: F2 },
      { message: 'FIXTURE peer wake', sendId: 's-revive-peer', label: 'blocker' },
    );

    expect(sent).toMatchObject({ ok: false, error: { code: 'send_refused' } });
    expect(JSON.stringify(sent)).toContain('the ferret is stopped');
    expect(ferrets.resumed).toEqual([]);
    expect(ferrets.typed).toEqual([]);
    await host.stop();
  });

  test('M3 an owner’s revive names no author: the owner’s own words stay the owner’s', async () => {
    const { host, ferrets, api } = await conversation(f => {
      stopped(f);
      f.resumeAs = 'writes-then-fails';
    });

    await api().send(F3, { kind: 'owner' }, { message: 'FIXTURE owner wake', sendId: 's-owner-fail' });

    expect(ferrets.resumed[0]).not.toHaveProperty('actor');
    await host.stop();
  });

  test('M3 only the owner’s own send revives: a ferret’s and the Warden’s are refused, the owner’s keeps its person origin', async () => {
    const { host, ferrets, api, warden } = await conversation(f => {
      stopped(f);
      f.resumeAs = 'nothing';
    });

    await api().send(F3, { kind: 'owner' }, { message: 'FIXTURE one', sendId: 's-origin-owner' });
    await api().send(
      F3,
      { kind: 'ferret', ferret: F2 },
      { message: 'FIXTURE two', sendId: 's-origin-ferret', label: 'blocker' },
    );
    await warden().send(F3, { kind: 'warden' }, { message: 'FIXTURE three', sendId: 's-origin-warden' });

    expect(ferrets.resumed.map(resumed => resumed.origin)).toEqual([PERSON_ORIGIN]);
    await host.stop();
  });
});

describe('M4 a turn that started after a send holds it off the retype', () => {
  const lost = async () => {
    const world = await conversation();
    world.ferrets.transcript = [otherEntry];
    await world.api().send(F1, { kind: 'owner' }, { message: 'FIXTURE worked on', sendId: 's-worked' });
    return world;
  };
  const changed = (world: Awaited<ReturnType<typeof conversation>>, state: 'working' | 'idle', change = 'state') =>
    fireChanged(world.built, {
      ferret: F1,
      state,
      previous: state === 'working' ? 'idle' : 'working',
      change,
    } as never);

  test('M4 a send typed at T, a ferret that goes to work at T+1s and no proof in the transcript is held at its deadline, not typed again', async () => {
    const world = await lost();
    await world.advance(1_000);
    changed(world, 'working');

    await world.advance(200_000, 5_000);

    expect(world.ferrets.typed).toEqual(['FIXTURE worked on']);
    expect((await world.stored('s-worked'))?.fate).not.toBe('timed_out');
    await world.host.stop();
  });

  test('M4 an idle boundary is no turn started: the same send is proven absent and typed again', async () => {
    const world = await lost();
    await world.advance(1_000);
    changed(world, 'idle');

    await world.advance(200_000, 5_000);

    expect(world.ferrets.typed).toEqual(['FIXTURE worked on', 'FIXTURE worked on']);
    expect(await world.stored('s-worked')).toMatchObject({ fate: 'timed_out' });
    await world.host.stop();
  });

  test('M4 a ferret the registry forgot is read afresh: its old turn state does not hold a send off', async () => {
    const world = await lost();
    await world.advance(1_000);
    changed(world, 'working');
    changed(world, 'idle', 'removed');

    await world.advance(200_000, 5_000);

    expect(world.ferrets.typed).toEqual(['FIXTURE worked on', 'FIXTURE worked on']);
    await world.host.stop();
  });
});

describe('m1 the pane is asked about a send by its own words', () => {
  test('distinct rows with identical masked words each use their own raw pane text', async () => {
    const secrets = ['FIXTURE-FIRST', 'FIXTURE-OTHER'];
    const world = await conversation(
      f => {
        f.transcript = [otherEntry];
      },
      undefined,
      secrets,
    );
    try {
      const ledger = new StateSendLedger(world.state, { now: () => START as Instant });
      for (let index = 0; index < secrets.length; index++) {
        const message = `${secrets[index]} held`;
        await ledger.accept(F1, {
          sendId: `collision-${index}`,
          acceptedAt: START,
          acceptedTurn: 1,
          path: 'direct',
          message,
          ...(index === 0 ? { matchText: message } : {}),
          fate: 'accepted',
          attempt: 1,
          attemptAt: START,
          senderKind: 'human',
        });
      }
      const real = world.ferrets.harness.bind(world.ferrets);
      world.ferrets.harness = async id => {
        const harness = await real(id);
        return harness === undefined
          ? undefined
          : {
              ...harness,
              heldAt: async text => {
                world.ferrets.heldAtAsked.push(text);
                return ok(text === `${secrets[1]} held` ? ('queue' as const) : undefined);
              },
            };
      };
      await world.api().sends(F1);
      expect(world.ferrets.heldAtAsked).toContain(`${secrets[0]} held`);
      expect(world.ferrets.heldAtAsked).toContain(`${secrets[1]} held`);
      expect(await world.stored('collision-0')).toMatchObject({ fate: 'accepted', attempt: 1 });
      expect(await world.stored('collision-1')).toMatchObject({ fate: 'queued', attempt: 1 });
      expect(world.ferrets.typed).toEqual([]);
    } finally {
      await world.host.stop();
    }
  });

  test('m1 a legacy row without matchText still finds its secret-carrying held copy by the original message', async () => {
    const message = 'FIXTURE-TOKEN legacy held';
    const { host, ferrets, api, state, stored, advance } = await conversation(
      f => {
        f.transcript = [otherEntry];
      },
      undefined,
      ['FIXTURE-TOKEN'],
    );
    try {
      await new StateSendLedger(state, { now: () => START as Instant }).accept(F1, {
        sendId: 'legacy-held',
        acceptedAt: START,
        acceptedTurn: 1,
        path: 'direct',
        message,
        fate: 'accepted',
        attempt: 1,
        attemptAt: START,
        senderKind: 'human',
      });
      const real = ferrets.harness.bind(ferrets);
      ferrets.harness = async id => {
        const harness = await real(id);
        return harness === undefined
          ? undefined
          : {
              ...harness,
              heldAt: async text => {
                ferrets.heldAtAsked.push(text);
                return ok(text === message ? ('queue' as const) : undefined);
              },
            };
      };
      await api().sends(F1);
      await advance(200_000, 5_000);
      expect(ferrets.heldAtAsked.length).toBeGreaterThan(0);
      expect(ferrets.heldAtAsked.every(text => text === message)).toBe(true);
      expect(ferrets.typed).toEqual([]);
      expect(await stored('legacy-held')).toMatchObject({ fate: 'queued', attempt: 1, message });
      expect((await stored('legacy-held'))?.matchText).toBeUndefined();
    } finally {
      await host.stop();
    }
  });
  test('m1 a send that carried a secret is looked for in the pane by the words it was typed with, not the masked ones', async () => {
    const { host, ferrets, api, stored, advance } = await conversation(
      f => {
        f.transcript = [otherEntry];
      },
      undefined,
      ['FIXTURE-TOKEN'],
    );
    const message = 'FIXTURE-TOKEN go on';
    await api().send(F1, { kind: 'owner' }, { message, sendId: 's-secret' });
    // A transcript enqueue settles it BEFORE paneHold: the settle's returned row is masked, and
    // trackedPane must still recover its original words rather than call this held copy absent.
    ferrets.transcript = [
      {
        id: 'queue-hold',
        role: 'system',
        at: PROOF_AT,
        text: message.replace('FIXTURE-TOKEN', '*'.repeat('FIXTURE-TOKEN'.length)),
        data: { proof: 'queue-operation', operation: 'enqueue' },
      },
    ];
    const real = ferrets.harness.bind(ferrets);
    ferrets.harness = async id => {
      const harness = await real(id);
      return harness === undefined
        ? undefined
        : {
            ...harness,
            heldAt: async text => {
              ferrets.heldAtAsked.push(text);
              return ok(text === message ? ('queue' as const) : undefined);
            },
          };
    };

    await advance(200_000, 5_000);

    expect(ferrets.heldAtAsked.length).toBeGreaterThan(0);
    expect(ferrets.heldAtAsked.every(text => text === message)).toBe(true);
    expect(ferrets.typed).toEqual([message]);
    expect(await stored('s-secret')).toMatchObject({ fate: 'queued', attempt: 1, message, matchText: message });
    await host.stop();
  });
});

describe('a message the runner held, whose agent ended before it took it', () => {
  test('is not sent, and is never typed again by itself when the ferret is back; one with the same words is judged for itself', async () => {
    const { host, ferrets, api, stored, advance } = await conversation(f => {
      f.transcript = [otherEntry];
      f.busy = true;
    });
    try {
      for (const sendId of ['s-went', 's-let-go'])
        await api().send(F1, { kind: 'owner' }, { message: 'go on', sendId });
      expect(await stored('s-let-go')).toMatchObject({ fate: 'queued', queueProof: 'pane' });
      const asked: string[] = [];
      const real = ferrets.harness.bind(ferrets);
      ferrets.harness = async id => {
        const harness = await real(id);
        return harness === undefined
          ? undefined
          : {
              ...harness,
              neverSent: async sendId => {
                asked.push(sendId);
                return sendId === 's-let-go';
              },
              heldAt: async () => ok('queue' as const),
            };
      };
      // It was stopped and is back at an idle prompt, with nothing of the message in its record.
      ferrets.busy = false;
      await advance(200_000, 5_000);
      expect(asked).toContain('s-went');
      expect(await stored('s-went')).toMatchObject({ fate: 'queued', attempt: 1 });
      expect(await stored('s-let-go')).toMatchObject({
        fate: 'timed_out',
        unaccountedReason: 'not_delivered',
        attempt: 1,
      });
      expect(ferrets.typed).toEqual([]);
      expect(ferrets.queued).toHaveLength(2);
    } finally {
      await host.stop();
    }
  });
});

describe('m2 a turn document is written once and says whose it is', () => {
  test('m2 two requests for one id at the same moment write one document, so none is left over for the owner’s words', async () => {
    const { host, ferrets, api } = await conversation();

    await Promise.all([
      api().send(F1, { kind: 'owner' }, { message: long(600), sendId: 's-twice-doc' }),
      api().send(F1, { kind: 'owner' }, { message: long(600), sendId: 's-twice-doc' }),
    ]);

    expect(ferrets.documents).toHaveLength(1);
    expect(ferrets.typed).toHaveLength(1);
    await host.stop();
  });

  test('m2 the Warden’s document is the Warden’s, a peer’s is the peer’s, and the owner’s carries no author', async () => {
    const { host, ferrets, api, warden } = await conversation();

    await warden().send(F1, { kind: 'warden' }, { message: long(600), sendId: 's-by-warden' });
    await api().send(F1, { kind: 'ferret', ferret: F2 }, { message: long(600), sendId: 's-by-peer', label: 'blocker' });
    await api().send(F1, { kind: 'owner' }, { message: long(600), sendId: 's-by-owner' });

    expect(ferrets.authors[0]).toEqual({ kind: 'ferretry', feature: 'Warden' });
    expect(ferrets.authors[1]).toMatchObject({ kind: 'ferret' });
    expect(ferrets.authors[2]).toBeUndefined();
    await host.stop();
  });
});

describe('m3 a harness this build does not know is trusted with nothing', () => {
  test('m3 a multi-line message is not pasted whole into an unknown harness: it goes by file', async () => {
    const { host, ferrets, api } = await conversation(f =>
      f.add({ id: F1, state: 'idle', mode: 'interactive', harness: 'mystery' as never }),
    );

    await api().send(F1, { kind: 'owner' }, { message: `${long(700)}\n${long(700)}`, sendId: 's-mystery' });

    expect(ferrets.typed).toEqual([turnInstruction(ferrets.turnFileOf(2))]);
    await host.stop();
  });

  test('m3 an unknown harness has no transcript reading: the send is unconfirmed and never typed again', async () => {
    const { host, ferrets, api, stored, advance } = await conversation(f =>
      f.add({ id: F1, state: 'idle', harness: 'mystery' as never }),
    );
    ferrets.transcript = [otherEntry];
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE mystery', sendId: 's-mystery-2' });

    await advance(150_000, 5_000);

    expect(await stored('s-mystery-2')).toMatchObject({ fate: 'unaccounted' });
    expect(ferrets.typed).toEqual(['FIXTURE mystery']);
    await host.stop();
  });
});

describe('ask.delivery:ferret answers an agenda ask through this same send path', () => {
  const delivery = (built: { half?: { hooks: Record<string, unknown> } }) =>
    built.half?.hooks['ask.delivery:ferret'] as {
      send(
        ferret: string,
        message: string,
        sendId: string,
        options?: { mayStart: boolean; answeredAt?: string; from?: string },
      ): Promise<void>;
      composer(ferret: string): Promise<string>;
      receipt(ferret: string, sendId: string): Promise<{ state: string; reason?: string }>;
    };

  test('an answer is typed as the owner’s own queued words, the composer never holds it back, and a repeat types nothing', async () => {
    const { host, ferrets, built } = await conversation();
    const hook = delivery(built);

    await hook.send('f1', 'yes, go', 'ask-1');
    await hook.send('f1', 'yes, go', 'ask-1');

    expect(ferrets.typed).toEqual(['yes, go']);
    expect(await hook.composer('f1')).toBe('empty');
    await host.stop();
  });

  test('words handed on from a ferret go as that ferret’s message, once: the ledger names it, and never the owner', async () => {
    const { host, ferrets, api, built, row, advance } = await conversation();
    const hook = delivery(built);

    await hook.send('f1', long(600), 'handed-on-1', { mayStart: false, from: F2 });
    await hook.send('f1', long(600), 'handed-on-1', { mayStart: false, from: F2 });

    // It does not break into the lead's work: a ferret's "action" message is held a minute in the mailbox, one message however often it is sent.
    expect(ferrets.typed).toEqual([]);
    expect((await api().queue(F1)).messages).toHaveLength(1);
    await advance(62_000);

    expect(ferrets.typed).toHaveLength(1);
    expect(ferrets.authors).toHaveLength(1);
    expect(ferrets.authors[0]).toMatchObject({ kind: 'ferret' });
    expect(await row('handed-on-1')).toMatchObject({ senderKind: 'agent', from: F2 });
    await host.stop();
  });

  test('a receipt is pending while nothing is recorded or the send is still on its way, and delivered on proof', async () => {
    const { host, ferrets, built } = await conversation();
    const hook = delivery(built);
    expect(await hook.receipt('f1', 'ask-none')).toEqual({ state: 'pending' });

    await hook.send('f1', 'FIXTURE answer', 'ask-2');
    expect(await hook.receipt('f1', 'ask-2')).toEqual({ state: 'pending' });

    ferrets.transcript = [userEntry('FIXTURE answer')];
    expect(await hook.receipt('f1', 'ask-2')).toEqual({ state: 'delivered' });
    await host.stop();
  });

  test('a receipt for a send that could not be proven is failed, with the reason the ledger gives, or else with its fate', async () => {
    const { host, ferrets, built, advance } = await conversation(f => {
      f.add({ id: F2, state: 'idle', harness: 'mystery' as never });
    });
    const hook = delivery(built);

    ferrets.transcript = [otherEntry];
    await hook.send('f1', 'FIXTURE lost', 'ask-lost');
    await hook.send('f2', 'FIXTURE mystery', 'ask-mystery');
    await advance(180_000, 5_000);

    expect(await hook.receipt('f1', 'ask-lost')).toEqual({ state: 'failed', reason: 'timed_out' });
    // An unproven landing stays pending for ten minutes after it was accepted (the ledger often proves it a moment later), then it is failed.
    expect(await hook.receipt('f2', 'ask-mystery')).toEqual({ state: 'pending' });
    await advance(600_000, 10_000);
    expect(await hook.receipt('f2', 'ask-mystery')).toMatchObject({ state: 'failed' });
    await host.stop();
  });

  test('an answer to a ferret that does not exist throws a plain error, never "try again"', async () => {
    const { host, built } = await conversation();
    const hook = delivery(built);

    const failure = await hook.send('nobody', 'hello', 'ask-3').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).name).not.toBe('AskNotTypedError');
    await host.stop();
  });

  test('an answer into an occupied composer is accepted and waits in the mailbox, which types it once the box is clear', async () => {
    const { host, ferrets, built } = await conversation();
    ferrets.occupiedBy = 'the owner is half way through typing this';
    const hook = delivery(built);

    // The mailbox owns ordering and waiting, so the composer is never a reason to hold the answer back in Asks.
    await hook.send('f1', 'yes', 'ask-4');

    expect(ferrets.typed).toEqual([]);
    expect(await hook.receipt('f1', 'ask-4')).toEqual({ state: 'pending' });
    await host.stop();
  });
});

/**
 * `fy send` / `fy reply` through the real route: the CLI gateway's own call is handed to the daemon half's mounted
 * handler (the shell's header forwarding and routing stand-in is the only fake), so what the route requires and what the
 * CLI sends meet here. The 5.0 preview refused every `fy send` with "a send must carry x-fy-request-id".
 */
describe('a CLI send crosses the real send route', () => {
  /** The plugin client the CLI holds, answered by the half's own handler: params, body and the one header a half may set. */
  const cliClient = (half: ReturnType<NonNullable<typeof mailboxDaemon.build>>): Pick<PluginClient, 'call'> => ({
    call: (async (
      key: string,
      init?: { params?: Record<string, string>; body?: unknown; headers?: Record<string, string> },
    ) => {
      const handler = (half.routes as Readonly<Record<string, RouteHandler | undefined>>)[key];
      if (handler === undefined) throw new Error(`the half serves no ${key}`);
      const response = await handler(
        callOf({ params: init?.params ?? {}, body: init?.body, headers: init?.headers ?? {} }),
      );
      return response.body === '' ? undefined : JSON.parse(response.body);
    }) as unknown as PluginClient['call'],
  });

  test('fy send is accepted, and a retry under the same id is the same message, not a second one', async () => {
    const { host, ferrets, built, row } = await conversation();
    const half = built.mailbox;
    if (half === undefined) throw new Error('the mailbox half was not built');
    const client = cliClient(half);

    const first = await new ClientConversationGateway(client, () => 'cli-send-1').send('f1', {
      message: 'FIXTURE hello',
    });
    expect(first).toMatchObject({ ferret: 'f1', sendId: 'cli-send-1' });
    expect(ferrets.typed).toEqual(['FIXTURE hello']);

    // The answer was lost, so the CLI goes again with the id it chose: the daemon finds the first message.
    const again = await new ClientConversationGateway(client, () => 'unused').send('f1', {
      message: 'FIXTURE hello',
      sendId: 'cli-send-1',
    });
    expect(again).toMatchObject({ ferret: 'f1', sendId: 'cli-send-1' });
    expect(ferrets.typed).toEqual(['FIXTURE hello']);
    expect(await row('cli-send-1')).toMatchObject({ message: 'FIXTURE hello' });
    await host.stop();
  });
});

describe('c58-16 an explicit retry types a send again only when the daemon proved it absent', () => {
  /** A send the tracker proved absent and gave up on (`timed_out`, retryable), with the pane then asked the same question. */
  const lost = async () => {
    const world = await conversation();
    world.ferrets.transcript = [otherEntry];
    await world.api().send(F1, { kind: 'owner' }, { message: 'FIXTURE lost', sendId: 's-lost' });
    await world.advance(180_000, 5_000);
    expect(await world.stored('s-lost')).toMatchObject({ fate: 'timed_out', retryable: true });
    return world;
  };

  test('c58-16 the port retries the send under its own id, as one more attempt, and answers the row', async () => {
    const { host, ferrets, api, stored } = await lost();
    const before = ferrets.typed.length;

    const retried = await api().retrySend(F1, 's-lost');

    expect(retried).toMatchObject({ ok: true, value: { sendId: 's-lost', fate: 'accepted' } });
    expect(ferrets.typed.slice(before)).toEqual(['FIXTURE lost']);
    expect(await stored('s-lost')).toMatchObject({ fate: 'accepted' });
    await host.stop();
  });

  test('c58-16 the route retries the same send and answers its record', async () => {
    const { host, ferrets } = await lost();
    const before = ferrets.typed.length;

    const answer = await host.request('POST', '/v1/ferrets/f1/sends/s-lost/retry', { as: owner(), body: {} });

    expect(answer.status).toBe(200);
    expect(ferrets.typed.slice(before)).toEqual(['FIXTURE lost']);
    await host.stop();
  });

  test('c58-16 a send nobody made, and one already delivered, are refused in the tracker’s words and type nothing', async () => {
    const { host, ferrets, api, advance } = await conversation();
    ferrets.transcript = [userEntry('FIXTURE seen')];
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE seen', sendId: 's-seen' });
    await advance(30_000, 5_000);
    const typed = ferrets.typed.length;

    expect(await api().retrySend(F1, 's-none')).toMatchObject({
      ok: false,
      error: { code: 'send_refused', message: expect.stringContaining('this ferret has no such message') },
    });
    expect(await api().retrySend(F1, 's-seen')).toMatchObject({
      ok: false,
      error: { code: 'send_refused', message: expect.stringContaining('already delivered') },
    });
    const route = await host.request('POST', '/v1/ferrets/f1/sends/s-none/retry', { as: owner(), body: {} });
    expect(route.status).toBe(409);
    expect(ferrets.typed).toHaveLength(typed);
    await host.stop();
  });

  test('c58-16 a send that may have landed is retried only when the caller forces it', async () => {
    const { host, ferrets, api, stored, advance } = await conversation();
    ferrets.transcript = [];
    await api().send(F1, { kind: 'owner' }, { message: 'FIXTURE unread', sendId: 's-unread' });
    await advance(150_000, 5_000);
    expect(await stored('s-unread')).toMatchObject({ fate: 'unaccounted' });
    const typed = ferrets.typed.length;

    expect(await api().retrySend(F1, 's-unread')).toMatchObject({
      ok: false,
      error: { code: 'send_refused', message: expect.stringContaining('may still have landed') },
    });
    expect(ferrets.typed).toHaveLength(typed);

    expect(await api().retrySend(F1, 's-unread', true)).toMatchObject({ ok: true, value: { sendId: 's-unread' } });
    expect(ferrets.typed.slice(typed)).toEqual(['FIXTURE unread']);
    await host.stop();
  });
});

describe('CORE-1e a big pasted message is queued, handed over and typed as a pointer, end to end', () => {
  const MIB = 1024 * 1024;

  test('CORE-1e a 3 MiB message is delivered once as the turn pointer, whole in the turn document, with a short row and no blob left', async () => {
    // The kernel's own state port over a memory disk: it refuses a record over 1 MiB, as the real one does.
    const state = kernelState.createStatePort({
      home: '/home/fy',
      pluginId: 'conversation',
      files: CONVERSATION_STATE,
      fs: kernelState.createMemoryHostFs(),
    });
    const { host, ferrets, api, stored } = await conversation(undefined, state);
    const message = `paste:${'y'.repeat(3 * MIB)}`;

    const sent = await api().send(F1, { kind: 'owner' }, { message, sendId: 's-3mib' });
    await settle();

    expect(sent).toMatchObject({ ok: true });
    // Delivered, and typed once: the pointer at the turn document, never the text.
    expect(ferrets.typed).toEqual([turnInstruction(ferrets.turnFileOf(2))]);
    expect(ferrets.documents).toHaveLength(1);
    expect(ferrets.documents[0]?.document).toBe(`${message}\n`);
    // The row and the inbox line are written and short: a preview, never the 3 MiB.
    const row = await stored('s-3mib');
    expect(row).toMatchObject({ path: 'turn-file', turn: 2, fate: 'accepted' });
    expect(row?.message.length).toBeLessThan(1_000);
    expect(row?.message.startsWith('paste:yyy')).toBe(true);
    // The queue's message left `queued` and its file is gone.
    expect(await state.list(QUEUE_BLOB_STATE)).toEqual([]);
    const queued = await new StateQueueStore(state).messages(F1);
    expect(queued.map(entry => [entry.id, entry.state])).toEqual([['s-3mib', 'delivered']]);
    await host.stop();
  }, 60_000);
});

/**
 * The answer that must never be lost, through the REAL mailbox (the queue, the send ledger, the revive): the fakes here are the ferret's harness, the
 * clock and Ferrets' own `resume` (which may refuse). Nothing in the adapter or the mailbox is made up.
 */
describe('an answer through the real mailbox is typed once, and only when it was really carried', () => {
  const stopped = (f: SendFerrets) => f.add({ id: F3, state: 'stopped' });
  type Hook = {
    send(
      ferret: string,
      message: string,
      sendId: string,
      options?: { mayStart: boolean; answeredAt?: string },
    ): Promise<void>;
    receipt(ferret: string, sendId: string): Promise<{ state: string; reason?: string }>;
  };
  const hookOf = (built: { half?: { hooks: Record<string, unknown> } }) =>
    built.half?.hooks['ask.delivery:ferret'] as Hook;
  const refused = (hook: Hook, id: string, ferret = 'f3') =>
    hook.send(ferret, 'FIXTURE answer', id, { mayStart: true }).then(
      () => 'ok',
      (error: unknown) => (error instanceof Error ? error.name : 'thrown'),
    );
  const rowsOf = async (
    api: () => { sends(ferret: FerretId): Promise<{ sends: readonly { sendId: string }[] }> },
    ferret: FerretId,
  ) => (await api().sends(ferret)).sends.map(entry => entry.sendId);

  test('J1 a start Ferrets refuses is refused on EVERY try (each under the next id of the mailbox); when it can start, the third try carries the words once, a fourth nothing', async () => {
    const { host, ferrets, built, api } = await conversation(f => {
      stopped(f);
      f.resumeAs = 'refuses';
    });
    const hook = hookOf(built);

    expect(await refused(hook, 'deliver:an_1')).not.toBe('ok');
    // The second try: the failed message is still kept under its id, and the mailbox must not read that as "already sent".
    expect(await refused(hook, 'deliver:an_1')).not.toBe('ok');
    expect(ferrets.resumed.length).toBeGreaterThanOrEqual(2);

    ferrets.resumeAs = 'carries';
    const before = ferrets.resumed.length;
    expect(await refused(hook, 'deliver:an_1')).toBe('ok');
    expect(ferrets.resumed.length).toBe(before + 1);
    expect(ferrets.resumed.at(-1)).toMatchObject({ ferret: F3, message: expect.stringContaining('FIXTURE answer') });
    // A fourth try carries nothing more: the words went with ONE revive.
    expect(await refused(hook, 'deliver:an_1')).toBe('ok');
    expect(ferrets.resumed.length).toBe(before + 1);
    expect(await rowsOf(api, F3)).toContain('deliver:an_1~3');
    await host.stop();
  });

  test('J2 two failures and a RESTART in between: the next number comes from the mailbox (~1, ~2 failed, so ~3), and the answer is carried once', async () => {
    const state = memoryStatePort(CONVERSATION_STATE);
    const first = await conversation(f => {
      stopped(f);
      f.resumeAs = 'refuses';
    }, state);
    const hook1 = hookOf(first.built);
    expect(await refused(hook1, 'deliver:an_2')).not.toBe('ok');
    expect(await refused(hook1, 'deliver:an_2')).not.toBe('ok');
    await first.host.stop();

    const second = await conversation(stopped, state);
    const hook2 = hookOf(second.built);
    expect(await refused(hook2, 'deliver:an_2')).toBe('ok');
    expect(second.ferrets.resumed).toHaveLength(1);
    expect(await rowsOf(second.api, F3)).toContain('deliver:an_2~3');
    expect(await refused(hook2, 'deliver:an_2')).toBe('ok');
    expect(second.ferrets.resumed).toHaveLength(1);
    await second.host.stop();
  });

  test('J3 accepted is not arrived: the receipt is pending until the transcript proves the carried words, and only then is it delivered', async () => {
    const { host, ferrets, built, advance } = await conversation(stopped);
    const hook = hookOf(built);

    expect(await refused(hook, 'deliver:an_3')).toBe('ok');
    expect(await hook.receipt('f3', 'deliver:an_3')).toEqual({ state: 'pending' });
    ferrets.transcript = [userEntry(turnInstruction(ferrets.turnFileOf(5)))];
    await advance(3_000);
    expect(await hook.receipt('f3', 'deliver:an_3')).toEqual({ state: 'delivered' });
    await host.stop();
  });

  test('J3b a message that failed in the queue reads PENDING (the next try sends it again under a new id), never "delivered" and never an end', async () => {
    const { host, ferrets, built } = await conversation(f => {
      stopped(f);
      f.resumeAs = 'refuses';
    });
    const hook = hookOf(built);
    expect(await refused(hook, 'deliver:an_4')).not.toBe('ok');
    expect(await hook.receipt('f3', 'deliver:an_4')).toEqual({ state: 'pending' });
    ferrets.resumeAs = 'carries';
    expect(await refused(hook, 'deliver:an_4')).toBe('ok');
    expect(await hook.receipt('f3', 'deliver:an_4')).toEqual({ state: 'pending' });
    await host.stop();
  });

  test('J4 the owner took the waiting message back (cancelled): nothing is typed under a new id, and the receipt says so (the row ends)', async () => {
    const { host, ferrets, built, api } = await conversation();
    ferrets.occupiedBy = 'the owner is half way through typing this';
    const hook = hookOf(built);

    expect(await refused(hook, 'deliver:an_5', 'f1')).toBe('ok');
    expect(await hook.receipt('f1', 'deliver:an_5')).toEqual({ state: 'pending' });
    expect(await api().cancelQueued(F1, 'deliver:an_5')).toMatchObject({ ok: true });
    ferrets.occupiedBy = undefined;

    expect(await refused(hook, 'deliver:an_5', 'f1')).toBe('ok');
    expect(await hook.receipt('f1', 'deliver:an_5')).toEqual({ state: 'failed', reason: 'cancelled' });
    expect(ferrets.typed).toEqual([]);
    expect(await rowsOf(api, F1)).not.toContain('deliver:an_5~2');
    await host.stop();
  });

  test('J5 a send that was typed and never found in the transcript is NOT typed again under a new id, and the receipt says it failed (the row ends with its word)', async () => {
    const { host, ferrets, built, api, advance } = await conversation();
    const hook = hookOf(built);
    ferrets.transcript = [otherEntry];
    expect(await refused(hook, 'deliver:an_6', 'f1')).toBe('ok');
    await advance(180_000, 5_000);
    const typed = ferrets.typed.length;

    expect(await hook.receipt('f1', 'deliver:an_6')).toEqual({ state: 'failed', reason: 'timed_out' });
    expect(await refused(hook, 'deliver:an_6', 'f1')).toBe('ok');
    expect(ferrets.typed).toHaveLength(typed);
    expect(await rowsOf(api, F1)).not.toContain('deliver:an_6~2');
    await host.stop();
  });

  test('J7 the box cannot be read: the send is KEPT untyped, the ferret ends (a money stop), and the ledger settles it timed_out / ferret_ended: NOTHING was typed, so the answer waits and is typed ONCE under ~2 when the ferret runs again', async () => {
    const { host, ferrets, built, api, advance, stored } = await conversation();
    const hook = hookOf(built);
    ferrets.unreadable = true;
    expect(await refused(hook, 'deliver:an_8', 'f1')).toBe('ok');
    expect(ferrets.typed).toEqual([]);
    expect(await hook.receipt('f1', 'deliver:an_8')).toEqual({ state: 'pending' });

    ferrets.setState(F1, 'stopped');
    ferrets.resumeAs = 'refuses';
    await advance(60_000, 5_000);
    // The ledger's own row: timed out because the ferret ended, never typed. (If the tracker did not settle it, this row is not the case it is about.)
    expect(await stored('deliver:an_8')).toMatchObject({ fate: 'timed_out', unaccountedReason: 'ferret_ended' });
    // Never "failed" (that would end the row and lose the answer): pending, and a later try waits for the ferret.
    expect(await hook.receipt('f1', 'deliver:an_8')).toEqual({ state: 'pending' });

    ferrets.unreadable = false;
    ferrets.resumeAs = 'carries';
    const before = ferrets.resumed.length;
    expect(await refused(hook, 'deliver:an_8', 'f1')).toBe('ok');
    expect(ferrets.resumed.length).toBe(before + 1);
    expect(ferrets.resumed.at(-1)).toMatchObject({ ferret: F1, message: expect.stringContaining('FIXTURE answer') });
    expect(await rowsOf(api, F1)).toContain('deliver:an_8~2');
    // And only once.
    expect(await refused(hook, 'deliver:an_8', 'f1')).toBe('ok');
    expect(ferrets.resumed.length).toBe(before + 1);
    await host.stop();
  });

  test('J8 the look before a try that may not start the ferret, through the real adapter: a stopped ferret waits (nothing started), an unreadable record refuses the try, an unknown one waits or is gone only with a whole roster', async () => {
    const { host, ferrets, built } = await conversation(stopped);
    const hook = hookOf(built);
    const strict = { mayStart: false };
    const errorOf = (ferret: string, options: { mayStart: boolean; answeredAt?: string }) =>
      hook.send(ferret, 'FIXTURE answer', 'deliver:an_9', options).then(
        () => 'ok',
        (error: unknown) => (error instanceof Error ? error.name + ': ' + error.message : 'thrown'),
      );

    // A stopped ferret is never started by a waiting answer: the item says it waits, and nothing was resumed.
    expect(await errorOf('f3', strict)).toContain('AskFerretStoppedError');
    expect(ferrets.resumed).toEqual([]);

    // An unknown ferret: while the roster is not whole the answer waits (it may still be loading); with a whole roster it is gone.
    expect(await errorOf('nobody', strict)).toContain('not known yet');
    ferrets.rosterWhole = true;
    expect(await errorOf('nobody', strict)).toContain('AskFerretGoneError');
    // A try that may start it meets the same: the send path says not found, and only a whole roster calls that gone.
    expect(await errorOf('nobody', { mayStart: true })).toContain('AskFerretGoneError');

    // The record cannot be read: nobody knows, so the try is refused with a plain error (never "stopped", never sent).
    ferrets.getFails = true;
    const unreadable = await errorOf('f3', strict);
    expect(unreadable).toContain('could not be looked up');
    expect(unreadable).not.toContain('AskFerretStoppedError');
    ferrets.getFails = false;
    expect(ferrets.resumed).toEqual([]);
    await host.stop();
  });

  test('J9 somebody stopped the ferret AFTER the answer (a decision): no try starts it, even in the first ten; stopped BEFORE the answer, the answer wakes it', async () => {
    const answeredAt = '2026-11-07T09:30:00.000Z';
    const { host, ferrets, built } = await conversation(f => {
      f.add({
        id: F3,
        state: 'stopped',
        stateAt: '2026-11-07T09:45:00.000Z' as Instant,
        cause: { kind: 'stopped' },
      });
    });
    const hook = hookOf(built);

    const failed = await hook.send('f3', 'FIXTURE answer', 'deliver:an_10', { mayStart: true, answeredAt }).then(
      () => 'ok',
      (error: unknown) => (error instanceof Error ? error.name : 'thrown'),
    );
    expect(failed).toBe('AskFerretStoppedError');
    expect(ferrets.resumed).toEqual([]);

    // The same ferret, stopped before the answer: the answer is what wakes it.
    ferrets.add({
      id: F3,
      state: 'stopped',
      stateAt: '2026-11-07T09:00:00.000Z' as Instant,
      cause: { kind: 'stopped' },
    });
    await hook.send('f3', 'FIXTURE answer', 'deliver:an_10', { mayStart: true, answeredAt });
    expect(ferrets.resumed).toHaveLength(1);
    await host.stop();
  });

  for (const parent of [
    {
      name: 'unaccounted (forced)',
      fate: 'unaccounted',
      force: true,
      extra: { unaccountedReason: 'transcript_unreadable' },
    },
    { name: 'timed_out (retryable)', fate: 'timed_out', force: false, extra: { retryable: true } },
  ] as const)
    test(`T3 an answer typed but not proven (a Tail row, ${parent.name}) that the owner SENT AGAIN from the chat: the child is delivered, so the answer is: nothing is typed again and the receipt is delivered`, async () => {
      const { host, ferrets, built, api, state, advance } = await conversation();
      const hook = hookOf(built);
      const ledger = new StateSendLedger(state, { now: () => START as Instant });
      // The parent exactly as the Tail host leaves it: typed into an idle Claude, not proven in its window.
      await ledger.accept(F1, {
        sendId: 'deliver:an_11',
        acceptedAt: START as Instant,
        acceptedTurn: 0,
        message: 'FIXTURE answer',
        path: 'direct',
        fate: parent.fate,
        owner: 'tail',
        senderKind: 'human',
        ...parent.extra,
      } as never);
      expect(await hook.receipt('f1', 'deliver:an_11')).toEqual(
        parent.fate === 'unaccounted' ? { state: 'pending' } : { state: 'failed', reason: 'timed_out' },
      );

      // "Send again" through the Tail host makes a CHILD with a new id, which that host then proves. The Mailbox does not use that way
      // now, so what it leaves in the real queue and the real ledger is laid down here.
      await new StateQueueStore(state).append(F1, {
        v: 1,
        kind: 'enqueued',
        at: START as Instant,
        message: {
          v: 1,
          id: 'child-of-an_11',
          retryOf: 'deliver:an_11',
          sender: 'human',
          text: 'FIXTURE answer',
          attachmentIds: [],
          enqueuedAt: START as Instant,
          state: 'delivered',
          stateAt: START as Instant,
          revision: 1,
        },
      });
      await ledger.accept(F1, {
        sendId: 'child-of-an_11',
        retryOf: 'deliver:an_11',
        acceptedAt: START as Instant,
        acceptedTurn: 0,
        message: 'FIXTURE answer',
        path: 'direct',
        fate: 'delivered',
        fateAt: START as Instant,
        owner: 'tail',
        senderKind: 'human',
      } as never);
      await advance(5_000, 1_000);

      // The outbox row asks again: nothing is typed under any id, and the answer has arrived.
      const typed = ferrets.typed.length;
      await hook.send('f1', 'FIXTURE answer', 'deliver:an_11', { mayStart: true });
      expect(ferrets.typed).toHaveLength(typed);
      expect(await hook.receipt('f1', 'deliver:an_11')).toEqual({ state: 'delivered' });
      expect((await api().sends(F1)).sends.map(row => row.sendId)).not.toContain('deliver:an_11~2');
      await host.stop();
    });

  for (const row of [
    { fate: 'unaccounted', at: START, force: true, extra: { unaccountedReason: 'transcript_unreadable' } },
    { fate: 'timed_out', at: START, force: false, extra: { unaccountedReason: 'not_delivered', retryable: true } },
    // Over a day old: never typed by itself any more, but a person may still ask for it.
    {
      fate: 'timed_out',
      at: '2026-11-05T09:00:00Z',
      force: false,
      extra: { unaccountedReason: 'not_delivered', retryable: true },
    },
  ] as const)
    test(`"Send again" on what the Tail host left (${row.fate}, of ${row.at}) types it once under its own id, and its proof is the answer's`, async () => {
      const { host, ferrets, built, api, state, advance } = await conversation();
      const hook = hookOf(built);
      await new StateSendLedger(state, { now: () => START as Instant }).accept(F1, {
        sendId: 'deliver:an_12',
        acceptedAt: row.at as Instant,
        acceptedTurn: 0,
        message: 'FIXTURE answer',
        path: 'direct',
        fate: row.fate,
        owner: 'tail',
        senderKind: 'human',
        ...row.extra,
      } as never);

      expect(await api().retrySend(F1, 'deliver:an_12', row.force)).toMatchObject({ ok: true });
      expect(ferrets.typed).toHaveLength(1);
      expect(ferrets.typed[0]).toContain('FIXTURE answer');
      ferrets.transcript = [userEntry(ferrets.typed[0] as string)];
      await advance(5_000, 1_000);
      expect(await hook.receipt('f1', 'deliver:an_12')).toEqual({ state: 'delivered' });

      await hook.send('f1', 'FIXTURE answer', 'deliver:an_12', { mayStart: true });
      await advance(60_000, 1_000);
      expect(ferrets.typed).toHaveLength(1);
      await host.stop();
    });

  /**
   * The ferret F3 gave its question up for one of F1, and the owner said something on that: the row Asks writes, in its real outbox. Each `look` is a
   * drainer of its own, as after a restart of the daemon in between, on the real mailbox, which lets no message of another ferret start one that is stopped.
   */
  const standing = async (built: Parameters<typeof hookOf>[0], what: 'answered' | 'back' | 'away' | 'more') => {
    const rig = await asksRig();
    const commit = async (statements: { sql: string; params: never[] }[], outbox: ReturnType<typeof toldBeside> = []) =>
      expect(
        await rig.store().commit({
          request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
          statements,
          changes: [],
          outbox: [...outbox],
        }),
      ).toMatchObject({ ok: true });
    await commit(
      [],
      toldBeside(
        [{ id: 9, ferret: 'f3', heard: 0, v: 1, done: false, tells: false }],
        { id: 7, ferret: 'f1', name: 'Theo', asks: true },
        { what, text: 'FIXTURE the sweet ones', sendId: 'deliver:an_70', at: '2026-11-07T09:30:00.000Z' },
      ),
    );
    const look = async (times: number, advance: (ms: number) => Promise<void>) => {
      for (let n = 0; n < times; n += 1) {
        await commit([{ sql: 'UPDATE outbox SET lease_until = 0', params: [] }]);
        const delivery = () => hookOf(built) as never;
        await new OutboxDrainer({
          store: rig.store(),
          delivery,
          nowMs: () => Date.now(),
          warn: () => undefined,
        }).drain();
        await advance(2_000);
      }
    };
    return { look, dispose: async () => await rig.dispose() };
  };
  const WAKE = 'tell:asks:wake:stands:A9:deliver:an_70';
  const early = '2026-11-07T09:00:00.000Z';
  const late = '2026-11-07T09:45:00.000Z';
  for (const row of [
    { when: 'sleeps since before the answer', what: 'answered', at: early, cause: 'ended', starts: true },
    { when: 'was stopped by the owner before the answer', what: 'answered', at: early, cause: 'stopped', starts: true },
    { when: 'was stopped by the owner after the answer', what: 'answered', at: late, cause: 'stopped', starts: false },
    { when: 'sleeps while the owner asks something back', what: 'back', at: early, cause: 'ended', starts: false },
    { when: 'sleeps while the owner puts it away', what: 'away', at: early, cause: 'ended', starts: false },
    { when: 'sleeps while a line is added', what: 'more', at: early, cause: 'ended', starts: false },
  ] as const)
    test(`J7 the ferret of a question that stood with another ${row.when}: ${row.starts ? 'started once' : 'not started'}; once it runs it has the words once, as the other ferret's`, async () => {
      const { host, ferrets, built, api, advance } = await conversation(f =>
        f.add({ id: F3, state: 'stopped', stateAt: row.at as Instant, cause: { kind: row.cause } } as never),
      );
      const { look, dispose } = await standing(built, row.what);
      await look(3, advance);
      const started = ferrets.resumed.map(each => each.message ?? '');
      expect(started).toEqual(row.starts ? [expect.stringContaining('^A9 was answered with ^A7')] : []);
      expect(started.join('')).not.toContain('the sweet ones');
      expect(ferrets.typed).toEqual([]);

      ferrets.setState(F3, 'idle');
      await look(3, advance);
      // A message of one ferret to another is held a minute in the mailbox.
      await advance(62_000);
      expect(ferrets.resumed).toHaveLength(row.starts ? 1 : 0);
      const { sends } = await api().sends(F3);
      const words = sends.filter(each => each.message.includes('the sweet ones'));
      expect(words).toEqual([expect.objectContaining({ from: 'f1' })]);
      expect(ferrets.typed).toHaveLength(1);
      expect(sends.filter(each => !words.includes(each)).map(each => each.sendId)).toEqual(row.starts ? [WAKE] : []);
      await dispose();
      await host.stop();
    });

  test('J8 the start of that ferret is refused: tried as often as for an answer of its own and no more, and once it runs it has the words once and no waking line', async () => {
    const { host, ferrets, built, advance } = await conversation(f => {
      f.add({ id: F3, state: 'stopped', stateAt: early as Instant, cause: { kind: 'ended' } } as never);
      f.resumeAs = 'refuses';
    });
    const { look, dispose } = await standing(built, 'answered');
    await look(START_TRIES + 4, advance);
    expect(ferrets.resumed).toHaveLength(START_TRIES);
    expect(ferrets.typed).toEqual([]);
    ferrets.resumeAs = 'carries';
    ferrets.setState(F3, 'idle');
    await look(3, advance);
    // A message of one ferret to another is held a minute in the mailbox.
    await advance(62_000);
    expect(ferrets.resumed).toHaveLength(START_TRIES);
    expect(ferrets.typed).toHaveLength(1);
    await dispose();
    await host.stop();
  });

  test('J6 waits behind a dialog, then the ferret STOPS and the message fails, then it runs again: the answer is typed ONCE', async () => {
    const { host, ferrets, built, api, advance } = await conversation();
    ferrets.occupiedBy = 'the owner is half way through typing this';
    const hook = hookOf(built);
    expect(await refused(hook, 'deliver:an_7', 'f1')).toBe('ok');
    expect(ferrets.typed).toEqual([]);

    ferrets.setState(F1, 'stopped');
    ferrets.occupiedBy = undefined;
    ferrets.resumeAs = 'refuses';
    await advance(30_000, 1_000);
    // Whatever the queue did with it, the answer is not "arrived": the receipt is pending or the next try sends it under the mailbox's next id.
    expect(await hook.receipt('f1', 'deliver:an_7')).not.toEqual({ state: 'delivered' });

    ferrets.resumeAs = 'carries';
    ferrets.setState(F1, 'idle');
    for (let attempt = 0; attempt < 3; attempt += 1) await refused(hook, 'deliver:an_7', 'f1');
    await advance(5_000, 1_000);
    expect(ferrets.typed.filter(text => text.includes('FIXTURE answer'))).toHaveLength(1);
    expect(await rowsOf(api, F1)).toEqual(expect.arrayContaining(['deliver:an_7']));
    await host.stop();
  });

  test('JH a HELD notice (a rule the owner removed) whose first try was cut off is really typed at the second, once, and never starts a stopped ferret', async () => {
    const { host, ferrets, built, advance } = await conversation();
    ferrets.occupiedBy = 'the owner is half way through typing this';
    const hook = hookOf(built);
    const held = (id: string) =>
      hook.send('f1', 'FIXTURE the owner removed your rule R1', id, { mayStart: false }).then(
        () => 'ok',
        (error: unknown) => (error instanceof Error ? error.name : 'thrown'),
      );

    // First try: the ferret runs but a person is typing: the message is accepted and kept in the queue, NOTHING is typed.
    expect(await held('tell:asks:n1')).toBe('ok');
    expect(ferrets.typed).toEqual([]);

    // The ferret is stopped and its start would be refused: the held notice waits, says so, and never calls the start.
    ferrets.setState(F1, 'stopped');
    ferrets.occupiedBy = undefined;
    ferrets.resumeAs = 'refuses';
    await advance(30_000, 1_000);
    expect(await held('tell:asks:n1')).toBe('AskFerretStoppedError');
    expect(ferrets.resumed).toEqual([]);

    // The ferret runs again and the box is free: the SECOND try really types it, once, seen in the window; a further try types nothing.
    ferrets.setState(F1, 'idle');
    for (let attempt = 0; attempt < 3; attempt += 1) await held('tell:asks:n1');
    await advance(5_000, 1_000);
    expect(ferrets.typed.filter(text => text.includes('the owner removed your rule R1'))).toHaveLength(1);
    expect(ferrets.resumed).toEqual([]);
    await host.stop();
  });
});
