import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { WARDEN_STATE } from '../../contract/index.ts';
import { DONE_ASK_MESSAGE } from '../../daemon/lib/index.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The done check (case 5) through the real subsystem: a merged PR and an idle ferret. It is asked once, and stopped ten minutes
 * later (inside fifteen), its lead hears of it once, and every refusal leaves the ferret exactly as it was.
 */

const TICK = 60_000;
const START = '2026-12-19T20:00:00.000Z';
const IDLE_SINCE = '2026-12-19T19:50:00.000Z';

function world(
  options: {
    readonly pr?: 'merged' | 'open';
    readonly mode?: 'auto' | 'interactive';
    readonly held?: boolean;
    readonly helper?: boolean;
    readonly working?: { readonly until: string };
    readonly config?: unknown;
  } = {},
) {
  const fake = fakeKernel({ config: wardenConfig(options.config ?? { enabled: true }), start: START });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('boss'), mode: 'auto', state: 'working' });
  ferrets.add({
    id: ferretId('f1'),
    mode: options.mode ?? 'auto',
    state: 'idle',
    stateAt: IDLE_SINCE as never,
    parent: ferretId('boss'),
    ...(options.working === undefined ? {} : { working: options.working as never }),
  });
  if (options.helper === true)
    ferrets.add({ id: ferretId('h1'), mode: 'auto', state: 'working', parent: ferretId('f1') });
  ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn' });
  ferrets.setPrompt(ferretId('boss'), { turnState: 'working' });
  const conversation = fakeConversation();
  const board = {
    focusOf: async () => ({
      card: {
        id: 'F11',
        laneId: 'review',
        links: { prs: [{ number: 77, state: options.pr ?? 'merged' }], docs: [] },
      },
      laneSet: { lanes: [{ id: 'review', category: 'review' }] },
    }),
  };
  const { asks } = wardenAsks();
  const hold = { held: options.held ?? false };
  let disarm: (() => void) | undefined;
  let subsystem = undefined as undefined | ReturnType<typeof createWardenSubsystem>;
  const boot = () => {
    subsystem = createWardenSubsystem({
      kernel: fake.kernel,
      accounts: () => ({ ownerHold: () => hold.held }) as never,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => board as never,
      runtimes: () => fakeRuntimes(),
      terminals: () => fakeTerminals([], {}),
      monotonicMs: () => fake.kernel.clock.nowMs(),
    });
    disarm = subsystem.arm();
  };
  boot();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  return {
    ...fake,
    ferrets,
    hold,
    /** Lets `seconds` pass in whole ticks, each one settled before the next. */
    pass: async (seconds: number): Promise<void> => {
      for (let elapsed = 0; elapsed < seconds * 1000; elapsed += TICK) {
        await fake.clock.advance(TICK);
        await settle();
      }
    },
    /** A daemon restart: every in-memory fact is gone, the state files stay. */
    restart: () => {
      disarm?.();
      boot();
    },
    typedTo: async (ferret: string) => (await conversation.sends(ferretId(ferret))).sends.map(send => send.message),
    state: async () => {
      const read = await fake.kernel.state.read(WARDEN_STATE);
      return (read as { value?: Record<string, unknown> }).value ?? {};
    },
  };
}

const TOLD = 'looked done (its PR #77 is merged) and is stopped; its work is saved';

describe('a ferret that finished and never said so', () => {
  it('should be asked once and stopped within fifteen minutes of a merged PR, and its lead told once', async () => {
    // Arrange
    const w = world();

    // Act
    await w.pass(8 * 60);
    const asked = (await w.typedTo('f1')).filter(text => text === DONE_ASK_MESSAGE);
    const stoppedEarly = [...w.ferrets.stops];
    await w.pass(10 * 60);
    await w.pass(30 * 60);

    // Assert
    should(asked).have.length(1);
    should(stoppedEarly).eql([]);
    should((await w.typedTo('f1')).filter(text => text === DONE_ASK_MESSAGE)).have.length(1);
    should(w.ferrets.stops).eql([
      { ferret: 'f1', how: 'polite', reason: 'done: its PR #77 is merged, no reply in 10 min' },
    ]);
    const told = (await w.typedTo('boss')).filter(text => text.includes(TOLD));
    should(told).have.length(1);
    should(told[0]).containEql('fy resume f1');
  });

  it('should not ask a second time, and still stop, across a restart between the question and the stop', async () => {
    // Arrange
    const w = world();
    await w.pass(8 * 60);

    // Act
    w.restart();
    await w.pass(20 * 60);

    // Assert
    should((await w.typedTo('f1')).filter(text => text === DONE_ASK_MESSAGE)).have.length(1);
    should(w.ferrets.stops).have.length(1);
    should((await w.typedTo('boss')).filter(text => text.includes(TOLD))).have.length(1);
  });

  const never: readonly (readonly [string, Parameters<typeof world>[0]])[] = [
    ['a PR that is still open', { pr: 'open' }],
    ['a ferret the owner started', { mode: 'interactive' }],
    ['a screen a person holds', { held: true }],
    ['a lead with a live helper', { helper: true }],
    ['declared long work', { working: { until: '2026-12-20T20:00:00.000Z' } }],
    ['the Warden switched off', { config: { enabled: false } }],
    ['stopping not allowed alone', { config: { enabled: true, mayActAlone: { kill: false } } }],
  ];
  for (const [name, options] of never) {
    it(`should leave it untouched with ${name}`, async () => {
      // Arrange
      const w = world(options);

      // Act
      await w.pass(60 * 60);

      // Assert
      should((await w.typedTo('f1')).filter(text => text === DONE_ASK_MESSAGE)).eql([]);
      should(w.ferrets.stops).eql([]);
      should((await w.typedTo('boss')).filter(text => text.includes(TOLD))).eql([]);
    });
  }
});
