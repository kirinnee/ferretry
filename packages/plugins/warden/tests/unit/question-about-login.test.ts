import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AutoMoveMemory,
  type AutoMoveSessionMemory,
  type AutoMoveSubject,
  EMPTY_AUTO_MOVE_MEMORY,
} from '../../daemon/lib/auto-move.ts';
import { questionAboutLogin } from '../../daemon/lib/auto-move-memory.ts';
import { proposalKey } from '../../daemon/lib/move-proposal.ts';

const NOW = Date.parse('2026-11-01T12:00:00.000Z');
const HOUR = 60 * 60_000;
const RESET = NOW + 2 * HOUR;
const LATER_RESET = NOW + 30 * HOUR;
const THERE: ReadonlySet<string> = new Set(['f1', 'f2']);

const asked = (
  episode: string,
  extra: Partial<NonNullable<AutoMoveSessionMemory['proposed']>> = {},
): AutoMoveSessionMemory => ({
  moves: [],
  proposed: {
    at: new Date(NOW).toISOString(),
    trigger: 'rate_limited',
    from: 'claude-a-wrapper',
    raiseKey: proposalKey({
      sessionId: 'f1',
      from: 'claude-a-wrapper',
      to: 'claude-b-wrapper',
      trigger: 'rate_limited',
      episode,
    }),
    ...extra,
  },
});

const memory = (sessions: Record<string, AutoMoveSessionMemory>): AutoMoveMemory => ({
  ...EMPTY_AUTO_MOVE_MEMORY,
  sessions,
});

const other = (resetAt = RESET): AutoMoveSubject => ({
  id: 'f2',
  agent: 'claude-a-wrapper',
  harness: 'claude',
  mode: 'auto',
  trigger: 'rate_limited',
  resetAt,
});

describe('the owner’s question about a login, and what it means for the other ferrets on it', () => {
  it('should hold for the others while the question is open', () => {
    should(questionAboutLogin(memory({ f1: asked(`r${String(RESET)}`) }), other(), NOW, new Set(['f1', 'f2']))).equal(
      'open',
    );
  });

  it('should hold a No for the others only for the limit it was given for', () => {
    const said = memory({ f1: asked(`r${String(RESET)}`, { rejected: true }) });
    should(questionAboutLogin(said, other(RESET), NOW, THERE)).equal('no');
    // A later limit of the same login (another reset) is a new matter: the No does not silence it.
    should(questionAboutLogin(said, other(LATER_RESET), NOW + 3 * HOUR, THERE)).equal(undefined);
  });

  it('should never count the ferret’s own question, or one about another login', () => {
    should(questionAboutLogin(memory({ f2: asked(`r${String(RESET)}`) }), other(), NOW, THERE)).equal(undefined);
    const elsewhere = asked(`r${String(RESET)}`, { from: 'claude-c-wrapper' });
    should(questionAboutLogin(memory({ f1: elsewhere }), other(), NOW, THERE)).equal(undefined);
  });

  it('should not let a question about a ferret that no longer sits at a limit mute the others', () => {
    const stopped = memory({ f1: asked(`r${String(RESET)}`) });
    should(questionAboutLogin(stopped, other(), NOW, new Set(['f2']))).equal(undefined);
  });

  it('should say nothing when nobody was asked', () => {
    should(questionAboutLogin(EMPTY_AUTO_MOVE_MEMORY, other(), NOW, THERE)).equal(undefined);
  });
});
