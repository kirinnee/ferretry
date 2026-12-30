import { describe, it } from 'bun:test';
import should from 'should';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import {
  defaultSessionResumeSettings as SETTINGS,
  isTerminalForResume,
  resumeTurnDocument,
  resumeTurnInstruction,
  type ResumeTarget,
} from '../../../../../daemon/lib/session/resume/index.ts';
function target(overrides: Partial<ResumeTarget> = {}): ResumeTarget {
  return { id: parseSessionId('session-1'), status: 'stopped', mode: 'auto', cwd: '/work', turn: 1, ...overrides };
}
describe('resume turn documents', () => {
  it('should carry the prompt and the protocol reminder', () => {
    // Act
    const actual = resumeTurnDocument('Fix the failing test', SETTINGS);

    // Assert
    should(actual).equal(`Fix the failing test\n`);
  });

  it('should point the agent at the file rather than paste the turn into a composer', () => {
    // Act
    const guest = '[message from a guest, a phone — not from the owner]\n> hi';
    should(resumeTurnInstruction('/s/turns/turn-004.md', guest)).startWith('A guest wrote to you, not the owner.');
    const actual = resumeTurnInstruction('/state/sessions/session-1/turns/turn-004.md', 'go on');

    // Assert
    should(actual).containEql('/state/sessions/session-1/turns/turn-004.md');
  });
});

describe('terminal classification', () => {
  it('should treat only genuinely finished statuses as terminal', () => {
    // Arrange
    const statuses = ['created', 'starting', 'running', 'retrying', 'kill_failed', 'failed', 'stopped'] as const;

    // Act
    const actual = statuses.map(status => isTerminalForResume(target({ status })));

    // Assert
    should(actual).deepEqual([false, false, false, false, false, true, true]);
  });

  it('should classify every status the state document can actually hold', () => {
    // The resumable set used to be the LIFECYCLE's six plus `retrying`, so a session sitting in any
    // of these parsed as nothing and the revive answered "session not found" about a session the
    // list was serving. They are ordinary non-terminal states — `stalled` and `rate_limited` are the
    // two an operator revives from — except `completed`, which has no agent left to type into.
    // Arrange
    const statuses = [
      'thinking',
      'tool_running',
      'awaiting_question',
      'awaiting_user',
      'interrupted',
      'rate_limited',
      'waiting',
      'stalled',
      'completed',
    ] as const;

    // Act
    const actual = statuses.map(status => isTerminalForResume(target({ status })));

    // Assert
    should(actual).deepEqual([false, false, false, false, false, false, false, false, true]);
  });
});
