import { ASK_STATES, NOTICE_BUZZ_URGENCY } from '@ferretry/core-asks/contract/v2';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import type { LivenessSample } from '@ferretry/plugin-terminals/contract';
import type { QueuedMessage } from '../../daemon/lib/protocol.ts';
import { WARDEN_STATE } from '../../contract/index.ts';
import { INTERRUPT_MESSAGE } from '../../daemon/lib/index.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from './asks.ts';
import { fakeKernel, wardenConfig } from './kernel.ts';
import { likeMailbox } from './like-mailbox.ts';
import type { realMailbox } from './real-mailbox.ts';

/**
 * THE STUCK LADDER'S WORLD, for the suites that drive it through the real subsystem: one ferret whose harness ignores Escape and every
 * word typed to it, its lead, and what Mailbox, Terminals and the machine say of them.
 */

const TICK = 30_000;

/** What the Kernel says of the machine (`MachineHold`). */
interface Hold {
  readonly shedOptional: boolean;
  readonly holdStarts: boolean;
  readonly reason: 'healthy' | 'delay' | 'memory' | 'daemon-memory' | 'load' | 'disk';
}
export const CALM: Hold = { shedOptional: false, holdStarts: false, reason: 'healthy' };
export const LOAD: Hold = { shedOptional: true, holdStarts: true, reason: 'load' };
export const LATE: Hold = { shedOptional: true, holdStarts: false, reason: 'delay' };

export function world(
  options: {
    readonly config?: unknown;
    /** These cases exercise resume/stop; the rolling restart rung has its own case. */
    readonly restartRung?: boolean;
    readonly restartRefusal?: 'machine' | 'login' | 'folder' | 'unreadable' | 'cause' | 'owner-stop' | 'start-fails';
    /** Something of the owner's is open on the ferret. */
    readonly held?: boolean;
    /** What the Kernel says of the machine from the start (it is read live at every look and can be set later: `world.machine`). */
    readonly machine?: Hold;
    /** The machine is calm at the nudge's first final check and the daemon is late by its second: the hold lands between the two. */
    readonly lateAfterFirstCheck?: boolean;
    /** The ferret has a lead; `false`: it is a top-level ferret and the owner is told instead. */
    readonly lead?: boolean;
    /** The lead is one the owner chats with; `'deaf'`: Mailbox can hand it nothing. */
    readonly chats?: true | 'deaf';
    /** The real Mailbox stands before the lead (`real-mailbox.ts`), on the same time. */
    readonly mailbox?: Awaited<ReturnType<typeof realMailbox>>;
    /** The lead works alone and is at rest. */
    readonly rests?: true;
    /** Mailbox answers `ok` but the harness withheld the key (a dialog on screen): nothing was pressed. */
    readonly withheld?: boolean;
    /** Mailbox refuses the words typed after Escape (the key itself goes). */
    readonly refuseWords?: boolean;
    /** What is sent to the ferret stays in Mailbox's own queue, for this reason, and is never typed. */
    readonly queueWaits?: 'busy' | 'unreadable';
    /** A second ferret of the same lead, `f2`, at work as the first one is. */
    readonly second?: true;
    /** Long work the ferret declared, until this instant. */
    readonly workingUntil?: string;
    /** How Terminals and Browsers answer for the ferret: a person watching one of its terminals, browser pages it holds, or a read that fails. */
    readonly surfaces?: 'viewed' | 'page' | 'terminals-fail' | 'browsers-fail';
  } = {},
) {
  const configured = options.config as { enabled?: boolean; mayActAlone?: Record<string, boolean> } | undefined;
  const fake = fakeKernel({
    config: wardenConfig({
      enabled: true,
      ...configured,
      mayActAlone: { restart: options.restartRung ?? false, ...configured?.mayActAlone },
    }),
    start: '2026-12-18T18:00:00.000Z',
  });
  const ferrets = new FakeFerrets();
  // As the real service says once every record was read; without it no old notice is ever closed.
  Object.assign(ferrets, { rosterComplete: async () => true });
  if (options.lead !== false)
    ferrets.add({
      id: ferretId('boss'),
      mode: options.chats === undefined ? 'auto' : 'interactive',
      state: options.chats === undefined && options.rests === undefined ? 'working' : 'idle',
    });
  ferrets.add({
    id: ferretId('f1'),
    mode: 'auto',
    state: 'working',
    ...(options.restartRung ? { runtime: 'test-runtime', login: 'test-login' } : {}),
    ...(options.lead === false ? {} : { parent: ferretId('boss') }),
    ...(options.workingUntil === undefined ? {} : { working: { until: options.workingUntil } as never }),
  });
  // Both are mid-turn with nothing asked of anyone; the model last wrote long ago.
  ferrets.setPrompt(ferretId('f1'), { turnState: 'working' });
  if (options.second === true) {
    ferrets.add({ id: ferretId('f2'), mode: 'auto', state: 'working', parent: ferretId('boss') });
    ferrets.setPrompt(ferretId('f2'), { turnState: 'working' });
  }
  ferrets.setPrompt(ferretId('boss'), {
    turnState: options.chats === undefined && options.rests === undefined ? 'working' : 'your-turn',
  });
  ferrets.handle = async id =>
    (await ferrets.get(id))?.state === 'stopped' ? undefined : (ferrets.launchOf(id) as never);
  const stop = ferrets.stop.bind(ferrets);
  ferrets.stop = async (id, how, reason, only) => {
    await stop(id, how, reason, only);
    if ((await ferrets.get(id))?.state === 'stopped')
      ferrets.setCauses(
        id,
        options.restartRefusal === 'cause'
          ? { kind: 'damaged', causes: [], unreadable: 1 }
          : {
              kind: 'read',
              causes: [
                {
                  at: new Date(fake.clock.nowMs()).toISOString() as never,
                  act: 'stop',
                  actor: { kind: options.restartRefusal === 'owner-stop' ? 'owner' : 'warden' },
                  bootId: 'test-boot',
                },
              ],
            },
      );
  };
  if (options.restartRefusal === 'folder') ferrets.workFolder = async () => undefined;
  if (options.restartRefusal === 'unreadable')
    ferrets.workFolder = async () => {
      throw Error('folder read failed');
    };
  const conversation = fakeConversation();
  likeMailbox(conversation, ferrets);
  /** Whether the owner holds the lead's screen, or has words of theirs in its box. */
  const atLead: { held: boolean; words: boolean; busy: boolean | 'send_unconfirmed' | 'session_send_failed' } = {
    held: false,
    words: false,
    busy: false,
  };
  if (options.chats !== undefined) {
    const send = conversation.send.bind(conversation);
    conversation.send = async (ferret, caller, request) =>
      ferret === ferretId('boss') && typeof atLead.busy === 'string'
        ? // Typed into the running turn, and no proof of it yet: Mailbox refuses, at every ask (`real-mailbox.ts` shows it).
          { ok: false, error: { code: atLead.busy, message: 'already typed, and nothing proved it landed' } }
        : ferret === ferretId('boss') && atLead.busy
          ? { ok: true, value: { ferret, disposition: 'queued', fate: 'accepted', waitReason: 'busy' } }
          : ferret === ferretId('boss') && (atLead.words || options.chats === 'deaf')
            ? {
                ok: false,
                error: { code: atLead.words ? 'composer_occupied' : 'session_launching', message: 'not typed' },
              }
            : await send(ferret, caller, request);
  }
  const { mailbox } = options;
  if (mailbox !== undefined) {
    const send = conversation.send.bind(conversation);
    conversation.send = async (ferret, caller, request) =>
      ferret === ferretId('boss') ? await mailbox.send(ferret, caller, request) : await send(ferret, caller, request);
  }
  if (options.queueWaits !== undefined) {
    const { queueWaits } = options;
    const send = conversation.send.bind(conversation);
    const waiting: QueuedMessage[] = [];
    // As the real Mailbox: what is for a ferret whose turn never ends stays in its queue, with who wrote it.
    conversation.send = async (ferret, caller, request) => {
      if (ferret !== ferretId('f1')) return await send(ferret, caller, request);
      const at = new Date(fake.clock.nowMs()).toISOString() as never;
      const id = request.sendId ?? `f1-${String(waiting.length)}`;
      if (!waiting.some(each => each.id === id))
        waiting.push({
          v: 1,
          id,
          ...(caller.kind === 'warden'
            ? { sender: 'daemon' as const, by: { kind: 'ferretry' as const, feature: 'Warden' } }
            : { sender: 'agent' as const, fromName: 'boss' }),
          text: request.message,
          attachmentIds: [],
          enqueuedAt: at,
          state: 'queued',
          stateAt: at,
          revision: 1,
          waitReason: queueWaits,
        });
      return {
        ok: true,
        value: { ferret, disposition: 'queued', fate: 'accepted', sendId: id, waitReason: queueWaits },
      };
    };
    conversation.queue = async ferret => ({ messages: ferret === ferretId('f1') ? [...waiting] : [] });
  }
  const modelWrote = (ferret: string, at: string): void =>
    conversation.setEvents(ferretId(ferret), [
      { kind: 'message', role: 'assistant', text: 'working', timestamp: at as never },
    ]);
  modelWrote('f1', '2026-12-18T17:00:00.000Z');
  if (options.second === true) modelWrote('f2', '2026-12-18T17:00:00.000Z');
  modelWrote('boss', '2026-12-18T17:00:00.000Z');
  const pressed: string[] = [];
  const asked: unknown[] = [];
  // The launch-bound harness ignores Escape, but its queued confirmation still decides whether a key may be pressed.
  Object.assign(ferrets, {
    harness: async (ferret: string) => ({
      observe: async () => ({ ok: true, value: { alive: true, dead: false, activeWork: true, promptReady: false } }),
      form: {
        keyOnly: async (key: string, only: { launch: string; confirm: () => Promise<boolean> }) => {
          asked.push({ key, launch: only.launch });
          if (options.withheld === true || !(await only.confirm()))
            return { ok: false, error: { refused: 'confirmation_declined', reason: 'withheld' } };
          pressed.push(ferret);
          return { ok: true, value: undefined };
        },
      },
    }),
  });
  if (options.refuseWords === true) {
    const send = conversation.send.bind(conversation);
    conversation.send = (async (ferret: never, caller: never, request: { message: string }) =>
      request.message === INTERRUPT_MESSAGE
        ? { ok: false, error: { kind: 'unavailable' } }
        : await send(ferret, caller, request as never)) as never;
  }
  // The lead is busy running a command the whole time (or at rest); only f1 is silent.
  const panes = {
    samples: {
      f1: { paneHash: 'frozen', subprocessAlive: false },
      boss:
        options.rests === true
          ? { paneHash: 'rest', subprocessAlive: false }
          : { paneHash: 'busy', subprocessAlive: true, subprocessKey: 'pid:1' },
    } as Record<string, LivenessSample>,
  };
  const view = {
    id: '0123456789ab',
    sessionId: 'f1',
    title: 'shell',
    state: 'running' as const,
    cols: 80,
    rows: 24,
    viewers: 1,
    createdAt: '2026-12-18T17:00:00.000Z' as never,
    lastActivityAt: '2026-12-18T17:00:00.000Z' as never,
  };
  const plain = fakeTerminals(options.surfaces === 'viewed' ? [view] : [], panes);
  const terminals =
    options.surfaces === 'terminals-fail'
      ? { ...plain, of: async () => Promise.reject(new Error('unreadable')) }
      : plain;
  const browsers =
    options.surfaces === 'page'
      ? { pagesOf: async () => [{ id: 'p1' }] }
      : options.surfaces === 'browsers-fail'
        ? { pagesOf: async () => Promise.reject(new Error('unreadable')) }
        : undefined;
  const hold = { held: options.held ?? false };
  const { asks } = wardenAsks();
  const runtimes = fakeRuntimes();
  const machine: { hold: Hold } = {
    hold: options.machine ?? {
      ...CALM,
      holdStarts: options.restartRung === true && options.restartRefusal === 'machine',
    },
  };
  let firstChecked = false;
  if (options.restartRung || options.machine !== undefined)
    Object.assign(fake.kernel, {
      loop: {
        machineHold: () => machine.hold,
        machineStrain: () => {
          // The nudge's gate reads the strain right after the hold: the first read is the first check, so the hold is set after it.
          // The pressure tick of the machine's own notice reads it too: only the nudge gate's reads count.
          const fromGate = !(new Error().stack ?? '').includes('170-machine-hold');
          if (options.lateAfterFirstCheck === true && fromGate && !firstChecked) {
            firstChecked = true;
            machine.hold = LATE;
          }
          return {};
        },
      },
    });
  if (options.restartRung) {
    runtimes.setCatalog([
      {
        name: 'test-runtime',
        wrapper: 'test-runtime',
        harness: 'test',
        credential: { id: 'test-login' },
        launch: { available: true },
        modelSet: { source: 'model-set', models: [] },
      },
    ] as never);
    runtimes.resolve = async () => ({ ok: true, runtime: { name: 'test-runtime' } }) as never;
  }

  const boot = () =>
    createWardenSubsystem({
      // A calm machine: the sweep's limits stretch with the load, and the test server's own is not the row's.
      hostLoad: () => ({ load1: 0, cores: 8 }),
      kernel: fake.kernel,
      accounts: () => ({ ownerHold: (id: string) => hold.held || (id === 'boss' && atLead.held) }) as never,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => undefined,
      runtimes: () => runtimes,
      ...(options.restartRung
        ? {
            logins: () => ({
              list: async () => ({
                logins: [
                  {
                    id: 'test-login',
                    status: { word: options.restartRefusal === 'login' ? 'checking' : 'ready' },
                    usage: { fiveHour: {}, weekly: {} },
                  },
                ],
              }),
            }),
          }
        : {}),
      terminals: () => terminals,
      ...(browsers === undefined ? {} : { browsers: () => browsers as never }),
      monotonicMs: () => fake.kernel.clock.nowMs(),
    });
  let subsystem = boot();
  const resume = ferrets.resume.bind(ferrets);
  ferrets.resume = async (id, message, settings) => {
    const stopped = (await ferrets.get(id))?.state === 'stopped';
    settings.decided?.(stopped ? 'relaunching' : 'running');
    if (!stopped) return { ok: true, value: id };
    const answer = await resume(id, message, settings);
    if (answer.ok && options.restartRefusal === 'start-fails') {
      const target = await ferrets.get(id);
      if (target === undefined) throw Error('missing fixture ferret');
      ferrets.add({
        ...target,
        state: 'stopped',
        cause: { kind: 'start_failed' },
        finishedAt: new Date(fake.clock.nowMs()).toISOString() as never,
      });
      return { ok: false, error: { code: 'failed', reason: 'the new harness failed to start' } };
    }
    if (answer.ok) {
      ferrets.relaunch(id);
      subsystem.launched(id);
    }
    return answer;
  };
  // Four turns of the event loop, not four 2 ms sleeps: one `pass` is a hundred ticks or more, and the sleeps were 25 of the 28 s this file took
  // on a server (measured: 28.3 s with `setTimeout(…, 2)`, 8.0 s with `Bun.sleep(0)`; every case still runs and passes).
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await Bun.sleep(0);
  };
  let disarm = subsystem.arm();
  return {
    ...fake,
    ferrets,
    /** The quiet notices on the owner's list that tell of a ferret that went silent. */
    notices: async () =>
      (
        await Promise.all(
          (await findAll(asks, { state: ['open'] })).map(async ask => String((await asks.show(ask.id))?.raiseKey)),
        )
      ).filter(key => key.includes('warden-lead-report.unanswered')),
    /** Everything open on the owner's agenda, by title. */
    items: async () => (await findAll(asks, { state: ['open'] })).map(ask => ask.title),
    /** Everything that ever was on it, closed or not. */
    everItems: async () => (await findAll(asks, { state: [...ASK_STATES] })).map(ask => ask.title),
    /** All that stands on the open items. */
    itemSays: async () =>
      JSON.stringify(
        await Promise.all((await findAll(asks, { state: ['open'] })).map(async ask => await asks.show(ask.id))),
      ),
    /** How many items buzzed the phone, closed ones too. */
    buzzes: async () =>
      (await findAll(asks, { state: [...ASK_STATES] })).filter(ask => ask.urgency >= NOTICE_BUZZ_URGENCY).length,
    /** The lead begins or ends a turn, as its record says it. */
    leadTurn: async (state: 'working' | 'idle') => {
      const boss = await ferrets.get(ferretId('boss'));
      if (boss !== undefined)
        ferrets.add({ ...boss, state, stateAt: new Date(fake.clock.nowMs()).toISOString() as never });
    },
    /** The lead is over, as its record says it. */
    leadEnds: async () => {
      const boss = await ferrets.get(ferretId('boss'));
      const at = new Date(fake.clock.nowMs()).toISOString() as never;
      if (boss !== undefined) ferrets.add({ ...boss, state: 'stopped', stateAt: at, finishedAt: at });
    },
    /** The owner puts away every item that is open. */
    gotIt: async () => {
      for (const ask of await findAll(asks, { state: ['open'] }))
        await asks.close(ask.id, { reason: 'dismissed' }, { requestId: `owner-${ask.id}` });
    },
    /** The owner's ONE joint item for the stops that need them (the stop ladder's). */
    stopItems: async () =>
      (
        await Promise.all(
          (await findAll(asks, { state: ['open'] })).map(async ask => String((await asks.show(ask.id))?.raiseKey)),
        )
      ).filter(key => key.includes('warden-stops')),
    /** A word of another ferret for the silent one. */
    anotherWrites: async () => {
      await conversation.send(
        ferretId('f1'),
        { kind: 'ferret', ferret: ferretId('f2') },
        { message: 'my part is done' },
      );
    },
    /** The lead sends its ferret something. */
    leadSends: async () => {
      const sends = conversation.sends.bind(conversation);
      const acceptedAt = new Date(fake.clock.nowMs()).toISOString() as never;
      await conversation.send(
        ferretId('f1'),
        { kind: 'ferret', ferret: ferretId('boss') },
        { message: 'take your time' },
      );
      // The real Mailbox writes who sent it and when (`from`, `acceptedAt`); the fake keeps neither.
      conversation.sends = async (...asked) => ({
        ...(await sends(...asked)),
        sends: (await sends(...asked)).sends.map(send =>
          send.message === 'take your time' ? { ...send, from: 'boss', acceptedAt } : send,
        ),
      });
    },
    pressed,
    hold,
    atLead,
    /** The machine as the Kernel reports it: set `hold` to change what the next look reads. */
    machine,
    asked,
    modelWrote,
    panes,
    /** Lets `seconds` pass in whole ticks, each one settled before the next. */
    pass: async (seconds: number): Promise<void> => {
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += TICK) {
        await mailbox?.advance(TICK);
        await fake.clock.advance(TICK);
        await settle();
      }
    },
    sweep: async () => {
      await subsystem.run(false);
      await settle();
    },
    /** A daemon restart: the monitor and every in-memory fact are gone, the state files stay. */
    restart: () => {
      (disarm as undefined | (() => void))?.();
      subsystem = boot();
      disarm = subsystem.arm();
    },
    typedTo: async (ferret: string) => (await conversation.sends(ferretId(ferret))).sends.map(send => send.message),
    state: async () => {
      const read = await fake.kernel.state.read(WARDEN_STATE);
      return (read as { value?: Record<string, unknown> }).value ?? {};
    },
  };
}

// A stop the Warden made is asked by the stop ladder (its question, after the one-message window); one it did not make is the lead's old notice.
export const TOLD =
  /(does not answer(, so the Warden stopped it|\. The Warden did not stop it))|a stop needs your answer/u;

/** The Warden may nudge and press Escape, and stops nothing. */
export const HANG_RULES = { enabled: true, layers: { jev: false, llm: false }, mayActAlone: { kill: false } };

/** Minutes go by, with a sweep every five. */
export const watch = async (w: ReturnType<typeof world>, minutes: number): Promise<void> => {
  for (let at = 0; at < minutes; at += 5) {
    await w.pass(5 * 60);
    await w.sweep();
  }
};

/** It works for a minute, then its screen stands still. */
export const freezes = async (w: ReturnType<typeof world>): Promise<void> => {
  for (const pane of ['reading the files', 'writing the first part']) {
    w.panes.samples.f1 = { pane, paneHash: pane, subprocessAlive: false };
    await w.pass(60);
  }
};
