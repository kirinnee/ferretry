import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretSummary, MoveOptions } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { ok } from '@ferretry/std';
import type { CatchUpEvent } from '../../daemon/lib/mcp-catch-up.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * MCP catch-up through the real subsystem: the event reaches the feature, the real hold reads and the Warden's switches
 * gate it, the restart is Ferrets' own move onto the same runtime, and what is waiting survives a daemon restart.
 */

const START = '2026-12-20T20:00:00.000Z';
const TICK = 10_000;

interface Options {
  readonly mode?: 'auto' | 'interactive';
  readonly state?: FerretSummary['state'];
  readonly config?: unknown;
  readonly held?: boolean;
  /** A Ferrets with no `move`: nothing can restart. */
  readonly noMove?: boolean;
}

function world(options: Options = {}) {
  const fake = fakeKernel({
    config: wardenConfig(options.config ?? { enabled: true, mcpCatchUp: true }),
    start: START,
  });
  const ferrets = new FakeFerrets();
  const moves: { readonly ferret: string; readonly runtime: string; readonly options: MoveOptions }[] = [];
  if (options.noMove !== true)
    Object.assign(ferrets, {
      move: async (ferret: string, runtime: string, asked: MoveOptions) => {
        if (asked.require !== undefined) should(await asked.require.stillAllowed?.()).be.true();
        moves.push({ ferret, runtime, options: asked });
        return ok((await ferrets.get(ferretId(ferret))) as FerretSummary);
      },
    });
  ferrets.add({
    id: ferretId('f1'),
    mode: options.mode ?? 'auto',
    state: options.state ?? 'idle',
    runtime: 'claude-a',
    model: 'claude-opus-5-5',
    effort: 'high',
  });
  ferrets.setPrompt(ferretId('f1'), { turnState: 'your-turn', turnStateAt: START });
  const conversation = fakeConversation({ now: () => new Date(fake.clock.nowMs()).toISOString() as never });
  const { asks } = wardenAsks();
  const hold = { held: options.held ?? false };
  const console = { revision: 0 };
  let claims = 0;
  let disarm: (() => void) | undefined;
  let behindListeners: ((event: CatchUpEvent) => Promise<void>)[] = [];
  let status!: ReturnType<typeof createWardenSubsystem>['status'];
  const boot = () => {
    behindListeners = [];
    const subsystem = createWardenSubsystem({
      kernel: fake.kernel,
      behindListeners,
      accounts: () => ({ ownerHold: () => hold.held }) as never,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => undefined,
      runtimes: () => fakeRuntimes(),
      terminals: () => ({
        ...fakeTerminals([], {}),
        paneHoldRevision: () => console.revision,
        claimForStop: () => {
          claims++;
          return { valid: () => true, release: () => {} };
        },
      }),
      monotonicMs: () => fake.kernel.clock.nowMs(),
    });
    disarm = subsystem.arm();
    status = subsystem.status;
  };
  boot();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  return {
    ...fake,
    ferrets,
    hold,
    console,
    moves,
    claims: () => claims,
    status: () => status(),
    scopedStatus: () => status({ mayRead: () => false }),
    asks,
    conversation,
    behind: async (): Promise<void> => {
      for (const listener of behindListeners)
        await listener({ server: 'linear', reason: 'signed-in', ferrets: ['f1'] });
      await settle();
    },
    tick: async (): Promise<void> => {
      await fake.clock.advance(TICK);
      await settle();
    },
    restart: () => {
      disarm?.();
      boot();
    },
  };
}

describe('MCP catch-up in the Warden', () => {
  it('should claim and move nothing with the default config, even after events and a reboot', async () => {
    const w = world({ config: {} });
    await w.behind();
    await w.tick();
    w.restart();
    await w.tick();
    should(w.moves).eql([]);
    should(w.claims()).eql(0);
    should((await w.status()).mcpOutdated).eql([{ ferret: 'f1', servers: ['linear'] }]);
    should((await w.scopedStatus()).mcpOutdated).be.undefined();
  });
  it('should restart a quiet autonomous ferret on its own runtime, keeping model and effort', async () => {
    const w = world();
    await w.behind();
    await w.tick();
    await w.tick();

    should(w.moves).have.length(1);
    should(w.moves[0]?.runtime).eql('claude-a');
    should(w.moves[0]?.options).containEql({
      movedBy: 'warden',
      actor: 'warden',
      conversation: 'resume',
      expectedAgent: 'claude-a',
      keep: { model: 'claude-opus-5-5', effort: 'high' },
    });
    should(w.moves[0]?.options.forceInflight).be.undefined();
    should(w.moves[0]?.options.require?.exactSettings).be.true();
    const claim = w.moves[0]?.options.require?.claimForStop?.();
    should(claim).not.be.undefined();
    claim!.release();
    should(w.moves[0]?.options.require?.holdRevision?.()).eql(0);
    w.console.revision += 1;
    should(w.moves[0]?.options.require?.holdRevision?.()).eql(1);
    should(await w.moves[0]?.options.require?.stillAllowed?.()).be.false();
    should((await w.conversation.sends(ferretId('f1'))).sends).eql([]);
  });

  for (const [what, options] of [
    ['an interactive ferret', { mode: 'interactive' }],
    ['a stopped ferret', { state: 'stopped' }],
    ['a busy ferret', { state: 'working' }],
    ['a ferret the owner holds', { held: true }],
    ['any ferret while the Warden is off', { config: { enabled: false } }],
  ] as const) {
    it(`should not restart ${what}`, async () => {
      const w = world(options);
      await w.behind();
      await w.tick();
      should(w.moves).eql([]);
    });
  }

  it('should still restart it after a daemon restart, once it is free', async () => {
    const w = world({ held: true });
    await w.behind();
    await w.tick();

    w.restart();
    w.hold.held = false;
    await w.tick();

    should(w.moves).have.length(1);
  });

  it('should do nothing where Ferrets cannot move a ferret', async () => {
    const w = world({ noMove: true });
    await w.behind();
    await w.tick();
    should(w.moves).eql([]);
  });
});
