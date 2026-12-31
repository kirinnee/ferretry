import { describe, it } from 'bun:test';
import should from 'should';
import { NOTICE_BUZZ_URGENCY } from '@ferretry/core-asks/contract/v2';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import type { LivenessSample } from '@ferretry/plugin-terminals/contract';
import type { QueuedMessage } from '../../daemon/lib/protocol.ts';
import { WARDEN_STATE } from '../../contract/index.ts';
import { INTERRUPT_MESSAGE, LADDER_STOP_REASON, REFLEX_NUDGE_MESSAGE } from '../../daemon/lib/index.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { likeMailbox } from '../support/like-mailbox.ts';

/**
 * The stuck ladder through the real subsystem: a fake harness that ignores Escape and every word typed to it is nudged,
 * interrupted, and then stopped by the Warden five minutes later, and its lead hears of it once.
 */

const TICK = 30_000;

/** What the Kernel says of the machine (`MachineHold`). */
interface Hold {
  readonly shedOptional: boolean;
  readonly holdStarts: boolean;
  readonly reason: 'healthy' | 'delay' | 'memory' | 'daemon-memory' | 'load' | 'disk';
}
const CALM: Hold = { shedOptional: false, holdStarts: false, reason: 'healthy' };
const LOAD: Hold = { shedOptional: true, holdStarts: true, reason: 'load' };
const LATE: Hold = { shedOptional: true, holdStarts: false, reason: 'delay' };

function world(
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
    /** The lead works alone and is at rest. */
    readonly rests?: true;
    /** Mailbox answers `ok` but the harness withheld the key (a dialog on screen): nothing was pressed. */
    readonly withheld?: boolean;
    /** Mailbox refuses the words typed after Escape (the key itself goes). */
    readonly refuseWords?: boolean;
    /** What is sent to the ferret stays in Mailbox's own queue, for this reason, and is never typed. */
    readonly queueWaits?: 'busy' | 'unreadable';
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
  const atLead = { held: false, words: false, busy: false };
  if (options.chats !== undefined) {
    const send = conversation.send.bind(conversation);
    conversation.send = async (ferret, caller, request) =>
      ferret === ferretId('boss') && atLead.busy
        ? { ok: true, value: { ferret, disposition: 'queued', fate: 'accepted', waitReason: 'busy' } }
        : ferret === ferretId('boss') && (atLead.words || options.chats === 'deaf')
          ? {
              ok: false,
              error: { code: atLead.words ? 'composer_occupied' : 'session_launching', message: 'not typed' },
            }
          : await send(ferret, caller, request);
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
    /** How many of them buzzed the phone. */
    buzzes: async () =>
      (await findAll(asks, { state: ['open'] })).filter(ask => ask.urgency >= NOTICE_BUZZ_URGENCY).length,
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
const TOLD = /(does not answer(, so the Warden stopped it|\. The Warden did not stop it))|a stop needs your answer/u;

describe('a ferret that ignores Escape', () => {
  it('should be nudged, interrupted, then stopped as the Warden, and its lead told once', async () => {
    // Arrange
    const w = world();

    // Act: past the nudge (5 min), the frozen time (15 min), the interrupt and its five minutes
    await w.pass(25 * 60);
    await w.sweep();
    await w.sweep();

    // Assert
    should(w.pressed).eql(['f1']);
    // Escape is asked the unattended way: nothing is pressed at a screen showing a prompt.
    should(w.asked.map(request => (request as { key: string }).key)).eql(['Escape']);
    should(w.ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: LADDER_STOP_REASON }]);
    should((await w.typedTo('f1')).filter(text => text === INTERRUPT_MESSAGE)).have.length(1);
    const told = (await w.typedTo('boss')).filter(text => TOLD.test(text));
    should(told).have.length(1);
    should(told[0]).containEql('the Warden stopped it');
    should(told[0]).containEql('fy resume f1');
    const state = await w.state();
    should(
      (state.actions as { action: string; outcome: string; by: string }[]).map(a => `${a.action}:${a.outcome}:${a.by}`),
    ).containDeepOrdered(['stop:done:warden', 'interrupt:done:warden', 'nudge:done:warden']);
    // The stopped episode stays as the record that the lead was told — once, whatever the receipts' retention.
    should((state.recoveryEpisodes as Record<string, { phase: string; told: boolean }>).f1).containDeep({
      phase: 'stopped',
      told: true,
    });
  });

  it('should tell the lead once and NEVER stop a ferret whose resume words were refused', async () => {
    // Arrange: Escape goes, the words never do
    const w = world({ refuseWords: true });

    // Act
    await w.pass(40 * 60);
    await w.sweep();

    // Assert
    should(w.pressed).eql(['f1']);
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('f1')).filter(text => text === INTERRUPT_MESSAGE)).eql([]);
    const told = (await w.typedTo('boss')).filter(text => text.includes('words to resume never reached it'));
    should(told).have.length(1);
    should(told[0]).containEql('The Warden did not stop it');
  });

  it('should start the five quiet minutes again when the owner held it mid-window, and not stop on the tick after they let go', async () => {
    // Arrange: Escape is pressed and the words delivered
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);

    // Act: the owner holds it past the five minutes, lets go, and one more minute passes
    w.hold.held = true;
    await w.pass(10 * 60);
    w.hold.held = false;
    await w.pass(60);
    await w.sweep();
    const early = [...w.ferrets.stops];
    await w.pass(6 * 60);
    await w.sweep();

    // Assert: only five unheld quiet minutes after the release stop it
    should(early).eql([]);
    should(w.ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: LADDER_STOP_REASON }]);
  });

  it('should not interrupt or stop while the owner has something open on it', async () => {
    // Arrange
    const w = world({ held: true });

    // Act
    await w.pass(40 * 60);

    // Assert
    should(w.pressed).eql([]);
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);
  });

  it('should only tell the lead, and never stop it, when mayActAlone.kill is off', async () => {
    // Arrange
    const w = world({ config: { enabled: true, mayActAlone: { kill: false } } });

    // Act
    await w.pass(40 * 60);
    await w.sweep();

    // Assert
    should(w.pressed).eql(['f1']);
    should(w.ferrets.stops).eql([]);
    const told = (await w.typedTo('boss')).filter(text => TOLD.test(text));
    should(told).have.length(1);
    should(told[0]).containEql('The Warden did not stop it');
    should(told[0]).containEql('fy stop f1');
  });

  it('should leave it running, and forget the ladder, when it shows a strong life sign after the interrupt', async () => {
    // Arrange
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);

    // Act: two minutes later it runs a command
    await w.pass(2 * 60);
    w.panes.samples.f1 = { paneHash: 'frozen', subprocessAlive: true, subprocessKey: 'pid:7' };
    await w.pass(10 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).eql([]);
    should(w.pressed).eql(['f1']);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);
    should((await w.state()).recoveryEpisodes ?? {}).eql({});
  });

  it('should discard an earlier daemon judgment and earn a fresh nudge before a later stop', async () => {
    // Arrange: interrupted, then the daemon restarts with a fresh monitor
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);
    w.restart();

    // The earlier counter cannot authorize a stop in the new daemon.
    await w.pass(6 * 60);
    should(w.ferrets.stops).eql([]);
    should(w.pressed).eql(['f1']);
    await w.pass(25 * 60);
    await w.sweep();

    // Assert
    should(w.pressed).eql(['f1', 'f1']);
    should((await w.typedTo('f1')).filter(text => text === REFLEX_NUDGE_MESSAGE)).have.length(2);
    should(w.ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: LADDER_STOP_REASON }]);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
  });

  it('should tell the owner quietly, not a lead, when it has none', async () => {
    // Arrange
    const w = world({ lead: false });

    // Act
    await w.pass(25 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).have.length(1);
    // Nobody leads it: the stop ladder raises the owner's ONE item at once, and the old notice is not made beside it.
    should(await w.stopItems()).have.length(1);
    should(await w.notices()).have.length(0);
  });

  it('should leave it alone, whatever it was doing, when the model answers within a minute of Escape', async () => {
    // Arrange: past the interrupt (about 17 minutes in)
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);

    // Act: the model writes ten seconds after the press, then the ferret goes quiet again
    w.modelWrote('f1', new Date(w.clock.nowMs() + 1_000).toISOString());
    await w.pass(15 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);
    should((await w.state()).recoveryEpisodes ?? {}).eql({});
  });

  it('should never stop a ferret whose Escape the harness withheld, and tell the lead it could not interrupt it', async () => {
    // Arrange: Mailbox says ok and presses nothing (a dialog was on screen)
    const w = world({ withheld: true });

    // Act
    await w.pass(60 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('f1')).filter(text => text === INTERRUPT_MESSAGE)).eql([]);
    const told = (await w.typedTo('boss')).filter(text => text.includes('could not press Escape for it'));
    should(told).have.length(1);
  });

  it('should not stop when the owner took something of it after the interrupt, and stop once it is theirs no more', async () => {
    // Arrange
    const w = world();
    await w.pass(17 * 60);
    should(w.pressed).eql(['f1']);

    // Act: the owner holds it through the five minutes
    w.hold.held = true;
    await w.pass(10 * 60);
    await w.sweep();
    const during = [...w.ferrets.stops];
    w.hold.held = false;
    await w.pass(10 * 60);
    await w.sweep();

    // Assert
    should(during).eql([]);
    should(w.ferrets.stops).have.length(1);
  });

  it('should do nothing to a ferret that declared long work, and act once the declaration has run out', async () => {
    // Arrange: declared for the first 45 minutes
    const w = world({ workingUntil: '2026-12-18T18:45:00.000Z' });

    // Act
    await w.pass(40 * 60);
    const during = { pressed: [...w.pressed], stops: [...w.ferrets.stops] };
    await w.pass(60 * 60);
    await w.sweep();

    // Assert
    should(during).eql({ pressed: [], stops: [] });
    should(w.pressed).eql(['f1']);
  });

  it('should tell a kill-off episode once, across a restart and past the receipts retention', async () => {
    // Arrange
    const w = world({ config: { enabled: true, mayActAlone: { kill: false } } });
    await w.pass(40 * 60);
    await w.sweep();
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);

    // Act: the daemon restarts, a day and an hour passes
    w.restart();
    await w.clock.advance(25 * 60 * 60 * 1000);
    await w.pass(40 * 60);
    await w.sweep();

    // Assert
    should(w.ferrets.stops).eql([]);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
  });

  it('should not act on a ferret whose surfaces it cannot prove are not the owner’s', async () => {
    for (const surfaces of ['viewed', 'page', 'terminals-fail', 'browsers-fail'] as const) {
      // Arrange
      const w = world({ surfaces });

      // Act
      await w.pass(40 * 60);

      // Assert
      should(w.pressed).eql([]);
      should(w.ferrets.stops).eql([]);
    }
  });
});

describe('one ferret that hangs is one case', () => {
  const quiet = { enabled: true, layers: { jev: false, llm: false }, mayActAlone: { kill: false } };
  const watch = async (w: ReturnType<typeof world>, minutes: number): Promise<void> => {
    for (let at = 0; at < minutes; at += 5) {
      await w.pass(5 * 60);
      await w.sweep();
    }
  };

  it('should be one ordinary message to the lead the owner chats with, and nothing on the agenda for ten minutes', async () => {
    const w = world({ chats: true, config: quiet });
    await watch(w, 30);
    should(w.pressed).eql(['f1']);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
    should(await w.items()).eql([]);
  });

  it('should be ONE item when the lead has the word, does nothing for ten minutes and nobody is above', async () => {
    for (const chats of [true, undefined] as const) {
      const w = world({ ...(chats === undefined ? { rests: true as const } : { chats }), config: quiet });
      await watch(w, 45);
      should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
      should(await w.items()).have.length(1);
      should(await w.buzzes()).equal(0);
    }
  });

  it('should be ONE item when that lead does not take it for ten minutes and nobody is above, gone once the ferret works again', async () => {
    const w = world({ chats: 'deaf', config: quiet });
    await watch(w, 30);
    should(await w.items()).eql([]);
    await watch(w, 25);
    const items = await w.items();
    should(items).have.length(1);
    should(items[0]).endWith('does not answer');
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);

    w.modelWrote('f1', new Date(w.clock.nowMs()).toISOString());
    w.panes.samples.f1 = { paneHash: 'works', subprocessAlive: true, subprocessKey: 'pid:2' };
    await watch(w, 10);
    should(await w.items()).eql([]);
  });

  /** It works for a minute, then its screen stands still. */
  const freezes = async (w: ReturnType<typeof world>): Promise<void> => {
    for (const pane of ['reading the files', 'writing the first part']) {
      w.panes.samples.f1 = { pane, paneHash: pane, subprocessAlive: false };
      await w.pass(60);
    }
  };

  describe.each(['busy', 'unreadable'] as const)('while the Warden’s own words wait in its queue (%s)', queueWaits => {
    it('should be ONE letter to the lead', async () => {
      const w = world({ chats: true, config: quiet, queueWaits });
      await freezes(w);
      await watch(w, 50);
      should(await w.typedTo('boss')).have.length(1);
      should(await w.items()).have.length(1);
    });

    it('should be ONE item of the owner where nobody leads', async () => {
      const w = world({ lead: false, config: quiet, queueWaits });
      await freezes(w);
      await watch(w, 50);
      should(await w.items()).have.length(1);
      should(await w.buzzes()).equal(1);
    });
  });

  it('should still say that a word of another ferret waits in its queue', async () => {
    const w = world({ chats: true, config: quiet, queueWaits: 'unreadable' });
    await w.anotherWrites();
    await watch(w, 50);
    const typed = await w.typedTo('boss');
    should(typed.filter(text => text.includes('1 message waiting'))).have.length(1);
    should(typed).have.length(2);
  });

  it('should wait for a lead whose box holds the owner’s words, and be no item of theirs when they send them', async () => {
    const w = world({ chats: true, config: quiet });
    w.atLead.words = true;
    await watch(w, 65);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);
    should(await w.items()).eql([]);
    w.atLead.words = false;
    await watch(w, 5);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
    should(await w.items()).eql([]);
  });

  it('should wait for a lead in the middle of a turn, and be no item when it hears at the end of it', async () => {
    const w = world({ chats: true, config: quiet });
    w.atLead.busy = true;
    await watch(w, 65);
    should(await w.items()).eql([]);
    w.atLead.busy = false;
    await watch(w, 5);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
    should(await w.items()).eql([]);
  });

  it('should follow no further a ferret its lead sent something to', async () => {
    const w = world({ chats: true, config: quiet });
    await watch(w, 25);
    should((await w.typedTo('boss')).filter(text => TOLD.test(text))).have.length(1);
    await w.leadSends();
    await watch(w, 50);
    should(await w.items()).eql([]);
  });

  it('should be one item after two hours when the owner still holds the only lead', async () => {
    const w = world({ chats: true, config: quiet });
    w.atLead.held = true;
    await watch(w, 120);
    should(await w.items()).eql([]);
    await watch(w, 35);
    should(await w.items()).have.length(1);
  });

  it('should go to the lead first also where the Warden may not nudge, and be one item for a ferret nobody leads', async () => {
    const mayNot = { ...quiet, mayActAlone: { kill: false, nudge: false } };
    const led = world({ chats: true, config: mayNot });
    await watch(led, 25);
    should((await led.typedTo('boss')).filter(text => text.includes('The Warden did nothing to it'))).have.length(1);
    should(await led.items()).eql([]);
    for (const config of [quiet, mayNot]) {
      const alone = world({ lead: false, config });
      await watch(alone, 40);
      should(await alone.items()).have.length(1);
      should(await alone.buzzes()).equal(1);
    }
  });
});

it('a failed ordinary start is left stopped by auto-revive too, with one attempt and one lead word', async () => {
  const w = world({
    restartRung: true,
    restartRefusal: 'start-fails',
    config: { enabled: true, mayActAlone: { kill: false } },
  });
  await w.pass(60 * 60);
  await w.sweep();
  should(w.ferrets.resumes.filter(r => r.ferret === 'f1')).have.length(1);
  should(w.ferrets.stops).have.length(1);
  should((await w.ferrets.get(ferretId('f1')))?.state).equal('stopped');
  const told = await w.typedTo('boss');
  should(told).have.length(1);
  should(told[0]).containEql('could not be started again');
});

it('conditionally stops and ordinarily resumes once, ending the episode while its budget survives a daemon restart', async () => {
  const w = world({ restartRung: true, config: { enabled: true, mayActAlone: { kill: false } } });
  await w.pass(25 * 60);
  await w.sweep();
  const starts = w.ferrets.resumes.filter(r => r.ferret === 'f1');
  should(starts).have.length(1);
  should(starts[0]?.message).equal(INTERRUPT_MESSAGE);
  should(w.ferrets.stops).eql([{ ferret: 'f1', how: 'polite', reason: LADDER_STOP_REASON }]);
  should((await w.state()).recoveryEpisodes ?? {}).eql({});
  const before = (await w.state()).recoveryRestarts;
  should((before as Record<string, string[]>).f1).have.length(1);
  w.restart();
  await w.pass(5 * 60);
  should((await w.state()).recoveryRestarts).eql(before);
  should(w.ferrets.resumes.filter(r => r.ferret === 'f1')).have.length(1);
  should((await w.typedTo('boss')).filter(text => TOLD.test(text))).eql([]);
});

it.each(['machine', 'login', 'folder', 'unreadable', 'cause', 'owner-stop'] as const)(
  'the real restart path refuses %s, leaves work, and tells one reason without another start',
  async restartRefusal => {
    const w = world({ restartRung: true, restartRefusal, config: { enabled: true, mayActAlone: { kill: false } } });
    await w.pass(30 * 60);
    await w.sweep();
    should(w.ferrets.resumes.filter(r => r.ferret === 'f1')).eql([]);
    const stopped = restartRefusal === 'cause' || restartRefusal === 'owner-stop';
    should(w.ferrets.stops).have.length(stopped ? 1 : 0);
    const told = await w.typedTo('boss');
    should(told).have.length(1);
    should(told[0]).containEql(stopped ? 'guarded restart is unknown' : 'did not restart f1: it was not safe to do so');
  },
);

it.each(['page', 'terminals-fail'] as const)(
  'a courtesy nudge and frozen flag still reach a ferret with %s; recovery leaves the held surface alone',
  async surfaces => {
    const w = world({ surfaces });
    await w.pass(20 * 60);
    await w.sweep();
    should((await w.typedTo('f1')).filter(text => text === REFLEX_NUDGE_MESSAGE)).have.length(1);
    const flags = (await w.state()).lastAnomalies as readonly { kind: string; sessionId: string }[];
    should(flags.some(flag => flag.kind === 'agent_frozen' && flag.sessionId === 'f1')).be.true();
    should(w.pressed).eql([]);
    should(w.ferrets.stops).eql([]);
  },
);

describe('a silent ferret on a busy machine', () => {
  const nudgesTo = async (w: ReturnType<typeof world>): Promise<string[]> =>
    (await w.typedTo('f1')).filter(text => text === REFLEX_NUDGE_MESSAGE);
  const delays = async (w: ReturnType<typeof world>): Promise<unknown> =>
    (((await w.state()).recoveryDelays ?? {}) as Record<string, unknown>).f1;

  it('should nudge it at the first look although the machine is held for load: a nudge is one typed line, needed most then', async () => {
    // Arrange
    const w = world({ machine: LOAD });

    // Act: past the nudge (5 min of silence), well before the frozen verdict (15 min)
    await w.pass(8 * 60);

    // Assert: one nudge, and its one try is the send itself (nothing was refused first, so no back-off grew)
    should(await nudgesTo(w)).have.length(1);
    should(await delays(w)).containDeep({ count: 1 });
    // Only the nudge: no Escape is pressed (that is the interrupt, still shed for load)
    should(w.pressed).eql([]);
  });

  it('should hold the nudge while the daemon itself is late, count no try, and send it at the very next look when it is not', async () => {
    // Arrange: the loop is late for longer than the whole back-off of an old refusal would last
    const w = world({ machine: LATE });

    // Act
    await w.pass(8 * 60);
    const waiting = { nudges: await nudgesTo(w), delay: await delays(w) };
    w.machine.hold = CALM;
    await w.pass(60);

    // Assert: nothing was typed and no try or delay was spent while it waited; one look after, it is typed once
    should(waiting).eql({ nudges: [], delay: undefined });
    should(await nudgesTo(w)).have.length(1);
  });

  it("should put the back-off back, and spend no try, when the daemon is late only at the nudge's second final check", async () => {
    // Arrange: calm at the first check, late by the second (both are made before the line is typed)
    const w = world({ machine: CALM, lateAfterFirstCheck: true });

    // Act
    await w.pass(8 * 60);
    const waiting = { nudges: await nudgesTo(w), delay: await delays(w) };
    w.machine.hold = CALM;
    await w.pass(60);

    // Assert: nothing was typed and the try the first check began was given back; one look after it is calm, the line is typed once
    should(waiting).eql({ nudges: [], delay: undefined });
    should(await nudgesTo(w)).have.length(1);
    should(await delays(w)).containDeep({ count: 1 });
  });

  it('should send ONE nudge, never two, when the hold flickers between looks', async () => {
    // Arrange
    const w = world({ machine: LATE });

    // Act: ten minutes, the daemon late at every other look
    for (let look = 0; look < 20; look += 1) {
      w.machine.hold = look % 2 === 0 ? LATE : CALM;
      await w.pass(30);
    }

    // Assert
    should(await nudgesTo(w)).have.length(1);
  });

  it('should say a hold on the interrupt once, and say it again only after five minutes of it', async () => {
    // Arrange: a nudge the ferret never answers, with the machine held for load from the start
    const w = world({ machine: LOAD });
    const said = async (): Promise<number> =>
      (((await w.state()).actions ?? []) as { action: string; outcome: string }[]).filter(
        act => act.action === 'interrupt' && act.outcome === 'held',
      ).length;

    // Act: past the frozen verdict (the interrupt is due and refused for load), then two minutes, then five more
    await w.pass(20 * 60);
    const first = await said();
    await w.pass(60);
    const soon = await said();
    await w.pass(4 * 60);
    const later = await said();

    // Assert: said once at the first look it was refused, not again within five minutes, and again once those five minutes were past
    should({ first, soon, later }).eql({ first: 1, soon: 1, later: 2 });
  });

  it('should keep the interrupt and the stop shed for load as before, and spend no try on them', async () => {
    // Arrange
    const w = world({ machine: LOAD });

    // Act: the nudge goes (5 min), then past the frozen verdict (15 min): the interrupt is due and refused for load
    await w.pass(8 * 60);
    const nudged = await delays(w);
    await w.pass(12 * 60);
    const loaded = { pressed: [...w.pressed], stops: [...w.ferrets.stops], delay: await delays(w) };
    w.machine.hold = CALM;
    await w.pass(60);

    // Assert: nothing was pressed or stopped while it was held, the refusals spent no try (the delay is still the nudge's), and
    // it is pressed at the next look
    should(loaded).eql({ pressed: [], stops: [], delay: nudged });
    should(w.pressed).eql(['f1']);
  });
});
