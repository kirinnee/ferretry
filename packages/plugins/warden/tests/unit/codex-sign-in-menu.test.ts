import { describe, it } from 'bun:test';
import should from 'should';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import { ownerHoldReason, type WardenOwnerHoldPorts } from '../../daemon/lib/owner-hold.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import type { MoveProposal } from '../../daemon/lib/move-proposal.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

/**
 * A Codex ferret stands on Codex's own sign-in menu ("Welcome to Codex") because its login ended. The menu is the
 * harness's screen for exactly that fact, so it must not hold the move off the dead login. An input card, a phone
 * approval or any other dialog still does.
 */

const SESSION = 'f0';
const NOW = Date.parse('2026-12-24T20:00:00.000Z');
const ENDED = { signIn: 2, reason: 'time_limit', since: '2026-12-24T13:17:00.000Z' };

/** What Codex draws before it has a login: a choice list under "Welcome to Codex". */
const signInMenu = {
  id: 'cccccccccccccccc',
  harness: 'codex',
  kind: 'sign-in',
  title: 'Welcome to Codex',
  options: [
    { number: 1, label: 'Sign in with ChatGPT', grantsTrust: false },
    { number: 2, label: 'Sign in with Device Code', grantsTrust: false },
    { number: 3, label: 'Provide your own API key', grantsTrust: false },
  ],
  selected: 1,
};

const hooksReview = {
  id: 'dddddddddddddddd',
  harness: 'codex',
  kind: 'hooks-review',
  title: 'Hooks need review',
  options: [{ number: 1, label: 'Review hooks', grantsTrust: false }],
  selected: 1,
};

const permission = {
  id: 'aaaaaaaaaaaaaaaa',
  harness: 'codex',
  tool: 'Bash',
  action: 'run',
  what: 'ls',
  question: 'Do you want to proceed?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'No', kind: 'deny' },
  ],
  selected: 1,
};

const onScreen = (harnessDialog: unknown, overrides: Partial<WardenOwnerHoldPorts> = {}): WardenOwnerHoldPorts => ({
  inputCardOpen: () => false,
  phoneApprovalOpen: () => false,
  planAwaitingOwner: () => false,
  heldSecrets: () => 0,
  surfaceAsked: async () => false,
  state: async () => ({ status: 'running', harnessDialog }),
  ...overrides,
});

describe('the owner hold on Codex’s sign-in menu', () => {
  it('should still hold a ferret that stands on the sign-in menu for any other move', async () => {
    // Act
    const held = await ownerHoldReason(onScreen(signInMenu), SESSION);
    const notEnded = await ownerHoldReason(onScreen(signInMenu), SESSION, { loginEnded: false });

    // Assert
    should(held).equal('it is waiting on a dialog: Welcome to Codex');
    should(notEnded).equal('it is waiting on a dialog: Welcome to Codex');
  });

  it('should not hold the move off the ferret’s own dead login for the sign-in menu', async () => {
    // Act
    const reason = await ownerHoldReason(onScreen(signInMenu), SESSION, { loginEnded: true });

    // Assert
    should(reason).be.undefined();
  });

  it.each([
    ['an input open for the owner', { inputCardOpen: () => true }, 'it has an input open for the owner'],
    [
      'a sign-in waiting on their phone',
      { phoneApprovalOpen: () => true },
      'it is waiting for the owner to approve a sign-in on their phone',
    ],
    ['a plan waiting for the owner', { planAwaitingOwner: () => true }, 'it has a plan waiting for the owner'],
    [
      'a screen of its state that cannot be read',
      { state: async () => ({ status: 'nonsense' }) },
      'its state could not be read',
    ],
  ])('should keep holding the move for %s, sign-in menu or not', async (_name, overrides, reason) => {
    // Act
    const held = await ownerHoldReason(onScreen(signInMenu, overrides), SESSION, { loginEnded: true });

    // Assert
    should(held).equal(reason);
  });

  it('should keep holding the move for every other dialog and for a permission prompt, dead login or not', async () => {
    // Act
    const hooks = await ownerHoldReason(onScreen(hooksReview), SESSION, { loginEnded: true });
    const prompt = await ownerHoldReason(
      onScreen(undefined, { state: async () => ({ status: 'running', permissionRequest: permission }) }),
      SESSION,
      { loginEnded: true },
    );

    // Assert
    should(hooks).equal('it is waiting on a dialog: Hooks need review');
    should(prompt).equal('it is waiting on a permission prompt');
  });
});

describe('a Codex ferret on its ended login, standing on the sign-in menu, the whole way', () => {
  const config = (): WardenConfig => ({
    ...DEFAULT_WARDEN_CONFIG,
    enabled: true,
    mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, resume: true },
    autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['login_ended'], targets: [] },
  });
  const fleet = [
    {
      config: { id: SESSION, mode: 'auto', agent: 'codex-a-wrapper', harness: 'codex', model: 'exact-model' },
      state: { status: 'running' },
      hasLiveMonitor: true,
    },
  ] as unknown as readonly WardenSessionView[];
  const world = () =>
    facts({
      now: new Date(NOW).toISOString(),
      runtimes: [runtime('codex-a', { harness: 'codex' }), runtime('codex-b', { harness: 'codex' })],
      credentials: [credential('codex-a-login', { ended: ENDED }), credential('codex-b-login')],
      tools: [tool('codex', true)],
    });

  const rig = (ports: WardenOwnerHoldPorts, asked: readonly MoveProposal[] = []) => {
    const proposed: MoveProposal[] = [];
    const moved: { sessionId: string; agent: string }[] = [];
    let agent = 'codex-a-wrapper';
    const service = new WardenAutoMoveService({
      // The owner's open approval for a proposal this rig (or an earlier one) raised: what `approve` checks before it moves anything.
      approvals: async (id, from, _since, askId) => {
        const known = [...asked, ...proposed].find(entry => entry.sessionId === id && entry.from === from);
        const row =
          known === undefined
            ? undefined
            : { at: new Date(NOW).toISOString(), askId: 'A1', from, trigger: known.trigger };
        return {
          open: row === undefined ? 0 : 1,
          rejected: false,
          ...(row === undefined || (askId !== undefined && askId !== row.askId) ? {} : { approval: row }),
        };
      },
      facts: async () => world(),
      lead: async () => 'pending',
      ownerHold: async (sessionId, opts) => await ownerHoldReason(ports, sessionId, opts),
      blockingJobs: async () => [],
      stopJobs: async () => ({ stopped: [], survivors: [] }),
      move: async (sessionId, request) => {
        moved.push({ sessionId, agent: request.agent });
        agent = request.agent;
      },
      propose: async proposal => {
        proposed.push(proposal);
        return 'raised';
      },
      resume: async () => undefined,
      launchOf: async () => ({ model: 'exact-model' }),
      agentOf: async () => agent,
      ledger: { read: async () => undefined, write: async () => undefined },
      notifyOwner: async () => undefined,
      emit: async () => undefined,
      journal: { record: () => undefined },
    });
    return { service, proposed, moved };
  };

  it('should become a candidate by the login’s own facts, and be moved off the dead login although the menu is on screen', async () => {
    // Arrange
    const r = rig(onScreen(signInMenu));

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(r.proposed.length).be.greaterThan(0);
    should([
      ...new Set(r.proposed.map(entry => `${entry.sessionId} ${entry.trigger} ${entry.from} -> ${entry.to}`)),
    ]).deepEqual(['f0 login_ended codex-a-wrapper -> codex-b-wrapper']);
  });

  it('should carry out the owner’s yes with the menu still on screen: proposed, approved, moved', async () => {
    // Arrange
    const r = rig(onScreen(signInMenu));
    await r.service.run({ fleet, config: config(), nowMs: NOW });
    const proposal = r.proposed[0] as MoveProposal;

    // Act
    const outcome = await r.service.approve(proposal, config(), NOW + 60_000, 'A1');

    // Assert
    should(outcome).equal('moved');
    should(r.moved).deepEqual([{ sessionId: SESSION, agent: 'codex-b-wrapper' }]);
  });

  it('should still refuse the owner’s yes while an input is open on that ferret', async () => {
    // Arrange
    const first = rig(onScreen(signInMenu));
    await first.service.run({ fleet, config: config(), nowMs: NOW });
    const proposal = first.proposed[0] as MoveProposal;
    const held = rig(onScreen(signInMenu, { inputCardOpen: () => true }), [proposal]);

    // Act
    const outcome = await held.service.approve(proposal, config(), NOW + 60_000, 'A1');

    // Assert
    should(outcome).deepEqual({
      refused: 'Not moved yet: it has an input open for the owner. When that is done, press Approve again.',
    });
    should(held.moved).deepEqual([]);
  });

  it('should stay put when an input is open on that ferret, whatever the menu says', async () => {
    // Arrange
    const r = rig(onScreen(signInMenu, { inputCardOpen: () => true }));

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(r.proposed).have.length(0);
  });
});
