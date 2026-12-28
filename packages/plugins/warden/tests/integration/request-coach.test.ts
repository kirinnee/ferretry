import { NETWORKS, providerNetwork } from '../support/offline.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { askQuestion, wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * Request coaching through the REAL Warden subsystem (Warden › People, case 14): a ferret that ended its turn on a question
 * to the owner, with no ask open, is told ONCE to raise one — within a coach tick — and the owner is told nothing. Every
 * refuse path: an interactive ferret, a ferret with a lead, an ask already open, a statement, someone at the ferret.
 */

const TICK = 30_000;
const QUESTION = 'The fix is ready.\n\nShall I open the PR now or wait for your review?';
const said = (text: string) => ({ kind: 'message' as const, role: 'assistant' as const, text });

function world(
  options: {
    readonly network?: (typeof NETWORKS)[number];
    readonly mode?: 'auto' | 'interactive';
    readonly parent?: string;
    readonly text?: string;
    readonly viewers?: number;
    readonly mayNudge?: boolean;
    /** The Mailbox refuses every Warden message (a stopped ferret: a stop stays stopped), counting each try. */
    readonly refuseSends?: boolean;
    readonly state?: 'idle' | 'stopped';
    /** The Kernel says the machine is overloaded, read live. */
    readonly overloaded?: () => boolean;
    /** The Agenda plugin is switched off on this machine. */
    readonly agendaOff?: boolean;
  } = {},
) {
  const fake = fakeKernel({
    config: wardenConfig({ enabled: true, ...(options.mayNudge === false ? { mayActAlone: { nudge: false } } : {}) }),
    start: '2026-12-19T18:00:00.000Z',
    agendaOff: options.agendaOff === true,
  });
  if (options.network !== undefined) Object.assign(fake.kernel, { fetch: providerNetwork(options.network) });
  const ferrets = new FakeFerrets();
  const conversation = fakeConversation();
  const ended = '2026-12-19T17:00:00.000Z' as never;
  if (options.parent !== undefined)
    ferrets.add({ id: ferretId(options.parent), mode: 'auto', state: 'working', stateAt: ended });
  ferrets.add({
    id: ferretId('f1'),
    mode: options.mode ?? 'auto',
    state: options.state ?? 'idle',
    stateAt: ended,
    ...(options.parent === undefined ? {} : { parent: ferretId(options.parent) }),
  });
  conversation.setEvents(ferretId('f1'), [said(options.text ?? QUESTION)]);
  const attempts: string[] = [];
  if (options.refuseSends === true)
    Object.assign(conversation, {
      send: async (ferret: string) => {
        attempts.push(ferret);
        return { ok: false as const, error: { code: 'refused', message: 'a stop stays stopped' } };
      },
    });
  const view = {
    id: '0123456789ab',
    sessionId: 'f1',
    title: 'shell',
    state: 'running' as const,
    cols: 80,
    rows: 24,
    viewers: options.viewers ?? 0,
    createdAt: ended,
    lastActivityAt: ended,
  };
  const { asks, store } = wardenAsks();
  const subsystem = createWardenSubsystem({
    kernel:
      options.overloaded === undefined
        ? fake.kernel
        : ({
            ...fake.kernel,
            loop: {
              ...fake.kernel.loop,
              machineHold: () => ({ shedOptional: options.overloaded?.() === true, holdStarts: false, reason: 'load' }),
            },
          } as never),
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets,
    conversation,
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => fakeRuntimes(),
    terminals: () => fakeTerminals(options.viewers === undefined ? [] : [view]),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  });
  const disarm = subsystem.arm();
  return {
    attempts,
    ferrets,
    conversation,
    store,
    /** Lets `looks` coach ticks pass, each one settled before the next. */
    look: async (looks = 1): Promise<void> => {
      for (let at = 0; at < looks; at += 1) {
        await fake.clock.advance(TICK);
        for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
      }
    },
    /** The words typed into `ferret` by the Warden. */
    told: async (ferret = 'f1'): Promise<readonly string[]> => {
      const { sends } = await conversation.sends(ferretId(ferret));
      return sends.map(send => String((send as { message?: string }).message ?? ''));
    },
    stop: () => (disarm as undefined | (() => void))?.(),
  };
}

describe('request coaching, through the real Warden', () => {
  it('should tell a ferret that ended on a question, once, to raise an ask', async () => {
    // Arrange
    const w = world();

    // Act: many ticks, one question
    await w.look(5);

    // Assert
    const told = await w.told();
    should(told).have.length(1);
    should(told[0]).containEql('fy agenda add');
    should(told[0]).not.containEql('fy notify');
    w.stop();
  });

  it('should send it to a notice, once, while the Agenda plugin is off', async () => {
    const w = world({ agendaOff: true });
    await w.look(5);
    const told = await w.told();
    should(told).have.length(1);
    should(told[0]).containEql('fy notify');
    should(told[0]).not.containEql('fy agenda');
    w.stop();
  });

  it('should wait while the machine is overloaded, and tell the ferret once when that is over', async () => {
    let overloaded = true;
    const w = world({ overloaded: () => overloaded });
    await w.look(3);
    const during = await w.told();
    overloaded = false;
    await w.look(3);
    should(during).eql([]);
    should(await w.told()).have.length(1);
    w.stop();
  });

  it('should leave nothing waiting in the queue when the word cannot be typed at once, and not try every look', async () => {
    const w = world();
    // Mailbox sees a turn running, so it queues what it is handed
    w.conversation.setTurn(ferretId('f1'), 'turn-1');
    await w.look(5);
    const { messages } = await w.conversation.queue(ferretId('f1'));
    should(messages.map(message => message.state)).eql(['cancelled']);
    w.stop();
  });

  it('should leave a ferret that ended on a statement alone', async () => {
    const w = world({ text: 'All done. The PR is merged.' });
    await w.look(3);
    should(await w.told()).eql([]);
    w.stop();
  });

  it('should not coach a ferret that already has an ask open', async () => {
    const w = world();
    await askQuestion(w.store, 'f1');
    await w.look(4);
    should(await w.told()).eql([]);
    w.stop();
  });

  it('should not start a ferret the Mailbox refuses, and not try again on a later tick', async () => {
    const w = world({ refuseSends: true });
    await w.look(6);
    should(w.attempts).have.length(1);
    should(await w.told()).eql([]);
    should((await w.ferrets.list()).map(ferret => ferret.state)).eql(['idle']);
    w.stop();
  });

  it('should not speak to a ferret that is already stopped', async () => {
    const w = world({ state: 'stopped', refuseSends: true });
    await w.look(4);
    should(w.attempts).eql([]);
    w.stop();
  });

  for (const [what, options] of [
    ['an interactive ferret: the owner is in it', { mode: 'interactive' as const }],
    ['a ferret with a lead: its question is the lead’s to hear', { parent: 'boss' }],
    ['a ferret someone has a terminal of open', { viewers: 1 }],
    ['a Warden that may not nudge alone', { mayNudge: false }],
  ] as const)
    it(`should type nothing at ${what}`, async () => {
      const w = world(options);
      await w.look(4);
      should(await w.told()).eql([]);
      w.stop();
    });
});

for (const network of NETWORKS)
  it('offline coach through late.outage: ' + network, async () => {
    const w = world({ network });
    try {
      await w.look(3);
      should((await w.told()).length).equal(network === 'refused' ? 0 : 1);
    } finally {
      w.stop();
    }
  });
