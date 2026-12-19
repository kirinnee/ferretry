import { describe, expect, test } from 'bun:test';
import { invalidArguments, parseBashArgs } from '../../../agent/modes/free/lib/bash-args.ts';

describe('invalid_arguments (agent.py:374-384)', () => {
  test('arguments that are not an object', () => {
    expect(invalidArguments('bash', 'ls')).toBe('bash: arguments must be a JSON object; nothing was run');
    expect(invalidArguments('bash', [1])).toBe('bash: arguments must be a JSON object; nothing was run');
    expect(invalidArguments('bash', null)).toBe('bash: arguments must be a JSON object; nothing was run');
  });

  test('a missing command is named and the arguments echoed', () => {
    expect(invalidArguments('bash', { description: 'x' })).toBe(
      'bash: missing or invalid argument(s) command; nothing was run. Received: {"description":"x"}',
    );
    expect(invalidArguments('bash', { command: 3 })).toContain('command');
  });

  test('timeout_s must be a number or a string of digits', () => {
    expect(invalidArguments('bash', { command: 'ls', timeout_s: 'soon' })).toBe(
      'bash: timeout_s must be a number of seconds; nothing was run',
    );
    expect(invalidArguments('bash', { command: 'ls', timeout_s: ' 30 ' })).toBeNull();
    expect(invalidArguments('bash', { command: 'ls', timeout_s: 30 })).toBeNull();
    expect(invalidArguments('bash', { command: 'ls', timeout_s: null })).toBeNull();
  });
});

describe('the timeout (agent.py:1496-1503)', () => {
  test('default 120 s', () => {
    expect(parseBashArgs({ command: 'ls' })).toEqual({ ok: true, command: 'ls', timeoutS: 120 });
  });

  test('the configured default replaces it', () => {
    expect(parseBashArgs({ command: 'ls' }, 30)).toEqual({ ok: true, command: 'ls', timeoutS: 30 });
  });

  test('1 and 86400 are the edges', () => {
    expect(parseBashArgs({ command: 'x', timeout_s: 1 })).toMatchObject({ ok: true, timeoutS: 1 });
    expect(parseBashArgs({ command: 'x', timeout_s: 86_400 })).toMatchObject({ ok: true, timeoutS: 86_400 });
  });

  test('outside 1..86400 the command is not run', () => {
    expect(parseBashArgs({ command: 'x', timeout_s: 0 })).toEqual({
      ok: false,
      message: 'bash: timeout_s must be between 1 and 86400 seconds, got 0; the command was not run',
    });
    expect(parseBashArgs({ command: 'x', timeout_s: 86_401 })).toMatchObject({ ok: false });
    expect(parseBashArgs({ command: 'x', timeout_s: -5 })).toMatchObject({ ok: false });
  });

  test('a number is truncated, a numeric string is read, a word is refused', () => {
    expect(parseBashArgs({ command: 'x', timeout_s: 2.9 })).toMatchObject({ ok: true, timeoutS: 2 });
    expect(parseBashArgs({ command: 'x', timeout_s: '45' })).toMatchObject({ ok: true, timeoutS: 45 });
    expect(parseBashArgs({ command: 'x', timeout_s: 'soon' })).toEqual({
      ok: false,
      message: 'bash: timeout_s must be a number of seconds, got "soon"; the command was not run',
    });
    expect(parseBashArgs({ command: 'x', timeout_s: '' })).toMatchObject({ ok: false });
    expect(parseBashArgs({ command: 'x', timeout_s: {} })).toMatchObject({ ok: false });
  });
});
