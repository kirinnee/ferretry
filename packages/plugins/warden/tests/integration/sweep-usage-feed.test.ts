import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId, T0 } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { askQuestion, wardenAsks } from '../support/asks.ts';
import { WARDEN_STATE } from '../../contract/index.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { credential, runtime, tool } from '../support/pack.ts';

/**
 * The sweep reads the SAME usage feed the auto-move reads (`050-moves.feature.ts`): through the real wiring
 * (`createWardenSubsystem`), a login Usage reports over its limit makes the sweep's failover status say so and the
 * demotion reconcile see the truth. An empty feed here (`usage.accounts: async () => []`) left both blind.
 */

const START = '2026-12-22T18:00:00.000Z';
const HOUR = 60 * 60 * 1000;

type Login = Parameters<typeof credential>[1];

function world(
  logins: Readonly<Record<string, Login>>,
  options: { readonly loginsDown?: boolean; readonly investigating?: boolean } = {},
) {
  const fake = fakeKernel({
    config: wardenConfig({
      enabled: true,
      ...(options.investigating === true
        ? { layers: { jev: false, llm: true }, minSpawnGapMinutes: 0, caps: { investigationUsdPerDay: 50 } }
        : {}),
      accounts: [{ agent: 'claude-a' }, { agent: 'claude-b' }],
      failover: { policy: 'fallback', failureThreshold: 2, cooldownMinutes: 30 },
    }),
    start: START,
  });
  const { asks, store } = wardenAsks();
  const ferrets = new FakeFerrets();
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => undefined,
    ferrets,
    conversation: fakeConversation(),
    asks,
    usage: () => ({ headroomPercent: async () => undefined }),
    board: () => undefined,
    terminals: () => undefined,
    runtimes: () =>
      ({
        catalog: async () => [runtime('claude-a'), runtime('claude-b')],
        tools: async () => [tool('claude', true)],
        resolve: async () => ({ ok: true }),
        default: async () => 'claude-a',
      }) as never,
    logins: () =>
      ({
        list: async () => {
          if (options.loginsDown === true) throw new Error('logins are down');
          return {
            logins: ['claude-a-login', 'claude-b-login'].map(id => credential(id, logins[id] ?? {})),
          };
        },
      }) as never,
  });
  return { ...fake, ferrets, store, subsystem };
}

/** A reading taken at `at`: the feed only counts a reading that is fresh when it is asked. */
const over = (at: string): Login => ({
  usage: { at, fiveHour: { usedPercent: 100, resetsAt: '2026-12-23T22:00:00.000Z' }, weekly: {} },
});
const roomy = (at: string): Login => ({ usage: { at, fiveHour: { usedPercent: 10 }, weekly: { usedPercent: 10 } } });
const OVER = over(START);
const ROOMY = roomy(START);
/** What the clock says after a demoted world waited three hours for its spawn. */
const LATER = '2026-12-22T21:00:00.000Z';

const rows = async (w: ReturnType<typeof world>) => (await w.subsystem.status()).failover?.accounts ?? [];

describe('the sweep reads the usage feed the auto-move reads', () => {
  it('should show an account whose login is over its limit as ineligible, with the quota that says so', async () => {
    // Arrange
    const w = world({ 'claude-a-login': OVER, 'claude-b-login': ROOMY });

    // Act
    const [a, b] = await rows(w);

    // Assert
    should(a?.agent).equal('claude-a');
    should(a?.eligible).equal(false);
    should(a?.reason).equal('at its usage limit (usage feed)');
    should(a?.quota?.atLimit).equal(true);
    should(b?.eligible).equal(true);
    should(b?.quota?.atLimit).equal(false);
  });

  it('should leave every account eligible, and say nothing it does not know, when no login has a fresh reading', async () => {
    // Arrange
    const w = world({});

    // Act
    const [a, b] = await rows(w);

    // Assert
    should([a?.eligible, b?.eligible]).eql([true, true]);
    should(a?.quota?.atLimit).be.undefined();
  });

  it('should leave every account eligible when the logins cannot be read (a blind feed condemns nobody)', async () => {
    // Arrange
    const w = world({ 'claude-a-login': OVER }, { loginsDown: true });

    // Act
    const [a, b] = await rows(w);

    // Assert
    should([a?.eligible, b?.eligible]).eql([true, true]);
  });
});

describe('the demotion reconcile sees the same feed', () => {
  /** `claude-a` was demoted six hours ahead; a ferret asked a question nobody answered, so a spawn is due. */
  async function demoted(logins: Readonly<Record<string, Login>>) {
    const w = world(logins, { investigating: true });
    await w.kernel.state.write(WARDEN_STATE, {
      format: 1,
      failover: {
        demotedUntil: { 'claude-a': '2026-12-23T00:00:00.000Z' },
        strikes: { 'claude-a': { count: 2, lastAt: START, lastReason: 'boom' } },
      },
    });
    w.ferrets.add({ id: ferretId('f1'), parent: ferretId('lead'), mode: 'auto', state: 'idle', stateAt: T0 });
    await askQuestion(w.store, 'f1');
    await w.clock.advance(3 * HOUR);
    return w;
  }

  it('should restore a demoted account the feed positively shows has room, and start on it', async () => {
    // Arrange
    const w = await demoted({ 'claude-a-login': roomy(LATER), 'claude-b-login': roomy(LATER) });

    // Act
    await w.subsystem.run(true);

    // Assert
    should(w.logged).containEql('fleet.warden_account_restored');
    should(w.ferrets.starts.filter(start => start.by === 'warden').map(start => start.runtime)).eql(['claude-a']);
  });

  it('should keep a demoted account demoted, and start on the next one, while the feed shows it over its limit', async () => {
    // Arrange
    const w = await demoted({ 'claude-a-login': over(LATER), 'claude-b-login': roomy(LATER) });

    // Act
    await w.subsystem.run(true);

    // Assert
    should(w.logged).not.containEql('fleet.warden_account_restored');
    should(w.ferrets.starts.filter(start => start.by === 'warden').map(start => start.runtime)).eql(['claude-b']);
  });

  it('should not lift a demotion on a login nothing fresh was measured for', async () => {
    // Arrange
    const w = await demoted({});

    // Act
    await w.subsystem.run(true);

    // Assert: no evidence is not good evidence; the account serves its cooldown, the next one is started.
    should(w.logged).not.containEql('fleet.warden_account_restored');
    should(w.ferrets.starts.filter(start => start.by === 'warden').map(start => start.runtime)).eql(['claude-b']);
  });
});
