import { describe, it } from 'bun:test';
import should from 'should';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import type { WardenAutoMovePorts } from '../../daemon/lib/auto-move-ports.ts';
import type { MoveProposal } from '../../daemon/lib/move-proposal.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

/**
 * A ferret whose login ENDED before its first answer has no conversation: a move would be refused with "nothing Ferretry can
 * resume", so the owner is never asked, no move is tried and the lead (else the owner's quiet list) hears it once. A ferret
 * with a conversation is moved as before; a read that fails changes nothing.
 */

const SESSION = 'f0';
const NOW = Date.parse('2026-12-24T20:00:00.000Z');
const ENDED = { signIn: 2, reason: 'time_limit', since: '2026-12-24T13:17:00.000Z' };

type Conversation = Awaited<ReturnType<NonNullable<WardenAutoMovePorts['conversationOf']>>>;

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
const world = (ended = true) =>
  facts({
    now: new Date(NOW).toISOString(),
    runtimes: [runtime('codex-a', { harness: 'codex' }), runtime('codex-b', { harness: 'codex' })],
    credentials: [credential('codex-a-login', ended ? { ended: ENDED } : {}), credential('codex-b-login')],
    tools: [tool('codex', true)],
  });

const rig = (conversation: (() => Promise<Conversation>) | undefined, signedIn = false) => {
  const proposed: MoveProposal[] = [];
  const moved: { sessionId: string; agent: string }[] = [];
  const told: { causeKey: string; cause: { kind: string; why?: { reason?: string } } }[] = [];
  let agent = 'codex-a-wrapper';
  const service = new WardenAutoMoveService({
    approvals: async (id, from, _since, askId) => {
      const known = proposed.find(entry => entry.sessionId === id && entry.from === from);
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
    facts: async () => world(!signedIn),
    lead: async request => {
      told.push(request as never);
      return 'pending';
    },
    ownerHold: async () => undefined,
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
    ...(conversation === undefined ? {} : { conversationOf: async () => await conversation() }),
    agentOf: async () => agent,
    ledger: { read: async () => undefined, write: async () => undefined },
    notifyOwner: async () => undefined,
    emit: async () => undefined,
    journal: { record: () => undefined },
  });
  return { service, proposed, moved, told };
};

/** The lines told about the missing conversation (a proposal may also tell the lead other things, such as a reading it lacks). */
const aboutConversation = (told: ReturnType<typeof rig>['told']) =>
  told.filter(entry => entry.cause.why?.reason?.includes('before its first answer') === true);

describe('a ferret whose login ended before its first answer', () => {
  it.each([
    ['no conversation was ever recorded', { id: undefined, present: undefined }],
    ['the conversation it names is proved gone from its home', { id: 'c1', present: false }],
  ])('should ask the owner nothing and move nothing when %s, and tell the lead once', async (_name, read) => {
    // Arrange
    const r = rig(async () => read);

    // Act: two sweeps
    await r.service.run({ fleet, config: config(), nowMs: NOW });
    await r.service.run({ fleet, config: config(), nowMs: NOW + 60_000 });

    // Assert
    should(r.proposed).have.length(0);
    should(r.moved).have.length(0);
    const lines = aboutConversation(r.told);
    should(lines.length).be.greaterThan(0);
    should([...new Set(lines.map(entry => entry.causeKey))]).have.length(1);
    should(lines[0]?.cause.kind).equal('cannot_move');
    should(lines[0]?.cause.why?.reason).equal(
      'Its login codex-a-wrapper ended before its first answer, so there is nothing to move. Sign in to codex-a-wrapper again, or start it again on another login.',
    );
  });

  it('should be proposed and moved as before when it has a conversation to resume', async () => {
    // Arrange
    const r = rig(async () => ({ id: 'c1', present: true }));

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(r.proposed.length).be.greaterThan(0);
    should(aboutConversation(r.told)).have.length(0);
  });

  it.each([
    ['the harness cannot tell whether it is in the home', async () => ({ id: 'c1', present: undefined })],
    ['the read says nothing', async () => undefined],
    [
      'the read fails',
      async (): Promise<Conversation> => {
        throw new Error('io');
      },
    ],
  ])('should be proposed as before when %s (a doubt never blocks)', async (_name, read) => {
    // Arrange
    const r = rig(read);

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(r.proposed.length).be.greaterThan(0);
    should(aboutConversation(r.told)).have.length(0);
  });

  it('should be proposed as before when the port is not served', async () => {
    // Arrange
    const r = rig(undefined);

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(r.proposed.length).be.greaterThan(0);
  });

  it('should say nothing more once the login is signed in again', async () => {
    // Arrange: the login is signed in again (no ended level), and the ferret still has no conversation
    const r = rig(async () => ({ id: undefined, present: undefined }), true);

    // Act
    await r.service.run({ fleet, config: config(), nowMs: NOW });

    // Assert
    should(r.proposed).have.length(0);
    should(r.moved).have.length(0);
    should(aboutConversation(r.told)).have.length(0);
  });

  it('should refuse the owner’s yes with the same words when the ferret has no conversation by then', async () => {
    // Arrange: a proposal raised while the ferret had a conversation; it is gone when the owner answers
    let present = true;
    const r = rig(async () => (present ? { id: 'c1', present: true } : { id: 'c1', present: false }));
    await r.service.run({ fleet, config: config(), nowMs: NOW });
    const proposal = r.proposed[0] as MoveProposal;
    present = false;

    // Act
    const outcome = await r.service.approve(proposal, config(), NOW + 60_000, 'A1');

    // Assert
    should(outcome).deepEqual({
      refused:
        'not moved: Its login codex-a-wrapper ended before its first answer, so there is nothing to move. Sign in to codex-a-wrapper again, or start it again on another login.',
    });
    should(r.moved).have.length(0);
  });
});
