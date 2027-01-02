import { describe, it } from 'bun:test';
import should from 'should';
import { findAll } from '../../daemon/ask-reads.ts';
import type { FerretId, FerretSummary, MoveOptions, FerretsApi } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import { err, instantFromEpochMs, ok, type Result } from '@ferretry/std';
import { WARDEN_STATE } from '../../contract/index.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { credential, runtime, tool } from '../support/pack.ts';

/**
 * A ferret that dies a THIRD time in a row on one login is not started there: another login is proposed (`revive-service`).
 * The proposal goes through the mover's owner-hold read, and a DEAD ferret has no screen for a person to hold: Ferrets says
 * it is stopped, and there is no prompt to read. That must not be read as "a person may hold it" (it kept every such ferret
 * on the login it kept dying on), while a LIVE ferret whose screen cannot be read, a person's own terminal on it, and
 * anything of the owner's open on it still hold the move (fail closed).
 */
const NOW = '2026-11-07T12:00:00.000Z';
const LIMITED = 'claude-a-wrapper';
const RUNTIMES = [runtime('claude-a'), runtime('claude-b')];
const at = (ms: number) => instantFromEpochMs(Date.parse(NOW) + ms);

class MovingFerrets extends FakeFerrets {
  readonly moves: { readonly ferret: string; readonly runtime: string; readonly options: MoveOptions }[] = [];
  async move(
    ferret: FerretId,
    target: string,
    options: MoveOptions,
  ): Promise<Result<FerretSummary, { code: string; reason: string }>> {
    this.moves.push({ ferret, runtime: target, options });
    const found = await this.get(ferret);
    return found === undefined ? err({ code: 'not_found', reason: 'no such ferret' }) : ok(found);
  }
}

interface Options {
  /** The ferret Ferrets reports: `stopped` (dead, its terminal gone) or `working`. */
  readonly state: 'stopped' | 'working';
  /** `unreadable`: Ferrets cannot show the screen (a dead ferret has none); otherwise it answers an idle prompt. */
  readonly screen?: 'unreadable' | 'readable';
  readonly viewers?: number;
  readonly held?: boolean;
}

async function world(options: Options) {
  const fake = fakeKernel({
    config: wardenConfig({ enabled: true, autoMove: { enabled: true, when: ['rate_limited'] } }),
    start: NOW,
  });
  const ferrets = new MovingFerrets();
  const id = ferretId('f1');
  ferrets.add({
    id,
    mode: 'auto',
    state: options.state,
    runtime: LIMITED,
    model: 'exact-model',
    ...(options.state === 'stopped' ? { stateAt: at(-120_000), cause: { kind: 'terminal_gone' as const } } : {}),
  });
  ferrets.setBootId('current-boot');
  ferrets.setCauses(id, {
    kind: 'read',
    causes: [{ at: at(-240_000), act: 'start', actor: { kind: 'owner' }, bootId: 'current-boot' }],
  });
  // The real Ferrets answer for a known ferret whose screen cannot be read (a dead ferret has none): never nothing.
  if (options.screen === 'unreadable') ferrets.prompt = async () => ({ unreadable: true as const });
  // The death is the third in a row on this login: two earlier revives, each within the quiet stretch.
  await fake.kernel.state.write(WARDEN_STATE, {
    format: 1,
    revive: {
      sessions: {
        f1: {
          revivedAt: at(-300_000),
          attempts: 2,
          crashRevives: 2,
          streak: { login: LIMITED, times: [at(-900_000), at(-300_000)] },
          recent: [at(-900_000), at(-300_000)],
        },
      },
      batches: [],
      refused: {},
    },
  });
  const terminals = fakeTerminals();
  if ((options.viewers ?? 0) > 0) terminals.of = async () => [{ viewers: options.viewers }] as never;
  const { asks } = wardenAsks();
  const runtimes = {
    catalog: async () => RUNTIMES,
    tools: async () => [tool('claude', true)],
    resolve: async () => ({ ok: true }),
    autoResume: async () => true,
  } as unknown as RuntimesApi;
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    ferrets: ferrets as unknown as FerretsApi,
    conversation: fakeConversation(),
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => runtimes,
    logins: () => ({ list: async () => ({ logins: [credential('claude-a-login'), credential('claude-b-login')] }) }),
    terminals: () => terminals,
    accounts: () => ({ ownerHold: () => options.held === true }),
  });
  const sweep = async () => {
    await subsystem.run(false);
    await new Promise(resolve => setTimeout(resolve, 10));
    return await subsystem.status();
  };
  const proposals = async () =>
    (await findAll(asks, { state: ['open'] }))
      .filter(ask => ask.type === 'permission' || ask.type === 'choice')
      .map(ask => ask.title);
  return { ferrets, sweep, proposals };
}

describe('a ferret dead three times in a row on one login', () => {
  it('should be PROPOSED another login, and not started where it keeps dying', async () => {
    const w = await world({ state: 'stopped', screen: 'unreadable' });
    const status = await w.sweep();
    const asked = await w.proposals();
    should(asked).have.length(1);
    should(asked[0]).containEql('claude-b-wrapper');
    should(w.ferrets.resumes).eql([]);
    should(w.ferrets.moves).eql([]);
    should(status.actions.some(action => action.detail.includes('died 3 times in a row'))).equal(true);
  });

  it('should still be held when a person has a terminal of it open', async () => {
    const w = await world({ state: 'stopped', screen: 'unreadable', viewers: 1 });
    const status = await w.sweep();
    should(status.actions.map(action => action.detail).join(' ')).containEql('terminal of it open');
    should(await w.proposals()).eql([]);
    should(w.ferrets.resumes).eql([]);
    should(w.ferrets.moves).eql([]);
  });

  it('should still be held when the owner has something open on it', async () => {
    const w = await world({ state: 'stopped', screen: 'unreadable', held: true });
    const status = await w.sweep();
    should(status.actions.map(action => action.detail).join(' ')).containEql('something of the owner');
    should(await w.proposals()).eql([]);
    should(w.ferrets.resumes).eql([]);
  });
});

describe('a LIVE ferret whose screen cannot be read', () => {
  it('should never be proposed a move: an unreadable screen of a live ferret is a person holding it', async () => {
    const w = await world({ state: 'working', screen: 'unreadable' });
    w.ferrets.setPaneLimits([
      { ferret: ferretId('f1'), login: 'claude-a-login', notice: "You've hit your usage limit", spend: false },
    ]);
    await w.sweep();
    await w.sweep();
    should(await w.proposals()).eql([]);
    should(w.ferrets.moves).eql([]);
  });
});
