import { describe, expect, test } from 'bun:test';
import { endedWhy } from '../../contract/index.ts';

describe('endedWhy: the one sentence for an end nobody chose', () => {
  test('should say each unchosen end, and nothing for a stop, a finish or a launch that never ran', () => {
    expect(endedWhy({ kind: 'signal', signal: 15 })).toBe('the agent was killed by signal 15');
    expect(endedWhy({ kind: 'signal', signal: 9 })).toBe(
      'the agent was killed by signal 9; the computer may have run out of memory',
    );
    expect(endedWhy({ kind: 'agent_crashed', exitCode: 2 })).toBe('the agent exited with code 2');
    expect(endedWhy({ kind: 'tmux_crashed' })).toBe('its terminal server crashed');
    expect(endedWhy({ kind: 'terminal_gone' })).toBe('its terminal ended and how it ended was not recorded');
    expect(endedWhy({ kind: 'terminal_gone', explained: 'cut off' })).toBe('cut off');
    expect(endedWhy({ kind: 'clean_exit' })).toBe('the agent exited on its own (exit code 0)');
    expect(endedWhy({ kind: 'login_ended' })).toBe('its login ended, so the agent could not go on');
    for (const cause of [{ kind: 'stopped' }, { kind: 'completed' }, { kind: 'start_failed' }] as const)
      expect(endedWhy(cause)).toBeUndefined();
    expect(endedWhy(undefined)).toBeUndefined();
  });

  test('should say why a launch that never ran failed when it was explained, and nothing when it was not', () => {
    expect(endedWhy({ kind: 'start_failed', explained: 'tmux is missing on this computer.' })).toBe(
      'tmux is missing on this computer.',
    );
    expect(endedWhy({ kind: 'start_failed' })).toBeUndefined();
  });
});
