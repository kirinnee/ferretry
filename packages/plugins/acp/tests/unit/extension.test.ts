import { describe, expect, test } from 'bun:test';
import {
  clampDeadline,
  failureOf,
  isExtensionMethod,
  jsonText,
  MAX_EXTENSION_DEADLINE_MS,
} from '../../daemon/lib/extension.ts';

describe('extension requests are bounded', () => {
  test('only _ferretry/<name> is an extension method: a standard ACP method is never sent through the API', () => {
    for (const method of ['_ferretry/app_call', '_ferretry/a.b-c_d', '_ferretry/apps/call'])
      expect(isExtensionMethod(method)).toBe(true);
    for (const method of [
      'session/prompt',
      'initialize',
      '_ferretry/',
      '_ferretry',
      'ferretry/x',
      '_ferretry/../x',
      '_ferretry/a b',
      '_ferretry/a\nb',
      `_ferretry/${'x'.repeat(101)}`,
      '_other/x',
    ])
      expect(isExtensionMethod(method)).toBe(false);
  });

  test('a deadline is clamped to 1 ms .. 2 min, and a number that is not finite reads as the longest', () => {
    expect(clampDeadline(0)).toBe(1);
    expect(clampDeadline(-5)).toBe(1);
    expect(clampDeadline(1500.9)).toBe(1500);
    expect(clampDeadline(10 ** 9)).toBe(MAX_EXTENSION_DEADLINE_MS);
    expect(clampDeadline(Number.NaN)).toBe(MAX_EXTENSION_DEADLINE_MS);
    expect(clampDeadline(Number.POSITIVE_INFINITY)).toBe(MAX_EXTENSION_DEADLINE_MS);
  });

  test('a value that cannot be written as JSON has no text', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(jsonText(loop)).toBeUndefined();
    expect(jsonText(1n)).toBeUndefined();
    expect(jsonText({ a: 1 })).toBe('{"a":1}');
    expect(jsonText(undefined)).toBe('null');
  });

  test("a failure is said in fixed words: the agent's own message and its own odd code are never passed on", () => {
    expect(failureOf({ kind: 'timeout' })).toEqual({ code: -32001, message: 'the agent did not answer in time' });
    expect(failureOf({ kind: 'exited' }).code).toBe(-32002);
    expect(failureOf({ kind: 'busy' }).code).toBe(-32003);
    expect(failureOf({ kind: 'error', code: -32601 })).toEqual({
      code: -32601,
      message: 'the agent answered with an error (-32601)',
    });
    expect(failureOf({ kind: 'error', code: 4242 })).toEqual({
      code: -32603,
      message: 'the agent answered with an error (other)',
    });
  });
});
