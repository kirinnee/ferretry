import { describe, it } from 'bun:test';
import should from 'should';
import { wardenAsks } from '../support/asks.ts';
import { type FerretId, type FerretSummary, type MoveOptions } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { err, ok, type Result } from '@ferretry/std';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { credential, runtime, tool } from '../support/pack.ts';

/**
 * A queue stuck behind a usage-limit menu, through the real subsystem (design: messages.mdx, Case 2). The ferret sits on a
 * login with a usage-limit menu up and a message waiting in Ferretry's queue far past due; the sweep moves it by the
 * existing move, once, and types nothing. A ferret a person holds is left alone.
 */

const MINUTE = 60_000;
const START = '2026-11-07T12:00:00.000Z';

class MovingFerrets extends FakeFerrets {
  readonly moves: { readonly ferret: string; readonly runtime: string; readonly options: MoveOptions }[] = [];
  async move(
    ferret: FerretId,
    target: string,
    options: MoveOptions,
  ): Promise<Result<FerretSummary, { code: string; reason: string }>> {
    this.moves.push({ ferret, runtime: target, options });
    const found = await this.get(ferret);
    if (found === undefined) return err({ code: 'not_found', reason: 'no such ferret' });
    return ok(this.add({ ...found, runtime: target }));
  }
}

function world(options: { readonly held?: boolean; readonly kind?: string } = {}) {
  const fake = fakeKernel({
    config: wardenConfig({ enabled: true, autoMove: { enabled: true, when: ['rate_limited'] } }),
    start: START,
  });
  const ferrets = new MovingFerrets();
  ferrets.add({
    id: ferretId('f1'),
    mode: 'auto',
    state: 'working',
    runtime: 'claude-a-wrapper',
    model: 'exact-model',
  });
  ferrets.setPrompt(ferretId('f1'), {
    dialog: { id: 'aaaaaaaaaaaaaaaa', harness: 'claude', kind: options.kind ?? 'usage-limit' },
  } as never);
  const conversation = fakeConversation();
  const queuedAt = new Date(Date.parse(START) - 90 * MINUTE).toISOString();
  Object.assign(conversation, {
    queue: async () => ({
      messages: [
        {
          v: 1,
          id: 'queued-1',
          sender: 'agent',
          fromName: 'jaeda',
          text: 'please look at this',
          attachmentIds: [],
          enqueuedAt: queuedAt,
          state: 'queued',
          stateAt: queuedAt,
          revision: 1,
          waitReason: 'dialog',
        },
      ],
    }),
  });
  const runtimes = {
    catalog: async () => [runtime('claude-a'), runtime('claude-b')],
    tools: async () => [tool('claude', true)],
    resolve: async () => ({ ok: true }),
  } as unknown as RuntimesApi;
  const { asks } = wardenAsks();
  const mount = () =>
    createWardenSubsystem({
      kernel: fake.kernel,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => undefined,
      runtimes: () => runtimes,
      logins: () => ({
        list: async () => ({
          logins: ['a', 'b'].map(id =>
            credential(`claude-${id}-login`, {
              allowAutoMove: true,
              usage: { at: START, fiveHour: { usedPercent: 5 }, weekly: {} },
            }),
          ),
        }),
      }),
      terminals: () => fakeTerminals(),
      accounts: () => ({ ownerHold: () => options.held === true }),
    });
  const subsystem = mount();
  return { ...fake, ferrets, conversation, subsystem, restart: mount };
}

describe('a queue stuck behind a usage-limit menu, through the daemon', () => {
  it('should move the ferret once by the existing move, and type nothing', async () => {
    const w = world();

    await w.subsystem.run(false);
    await w.subsystem.run(false);

    should(w.ferrets.moves.map(move => [move.ferret, move.runtime])).eql([['f1', 'claude-b-wrapper']]);
    should(w.ferrets.moves[0]?.options.actor).equal('warden');
    should((await w.conversation.sends(ferretId('f1'))).sends).be.empty();
  });

  it('should not try again in a new daemon process, which keeps the episode in its state file', async () => {
    const w = world();
    await w.subsystem.run(false);
    should(w.ferrets.moves).have.length(1);

    const again = w.restart();
    await again.run(false);

    should(w.ferrets.moves).have.length(1);
  });

  it('should leave a ferret an owner holds alone', async () => {
    const w = world({ held: true });

    await w.subsystem.run(false);

    should(w.ferrets.moves).be.empty();
  });

  it('should leave a screen a dead login put up to the sweep’s own login wave', async () => {
    const w = world({ kind: 'login-ended' });

    await w.subsystem.run(false);

    should(w.ferrets.moves).be.empty();
  });
});
