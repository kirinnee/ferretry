import { describe, expect, test } from 'bun:test';
import { waitFailureOf } from '../../../../cli/lib/wait/failure.ts';

const withFields = (name: string, fields: Record<string, unknown>): Error =>
  Object.assign(new Error(name), { name }, fields);

describe('what a failed look of a wait says about the machine', () => {
  test('a daemon that was not there (refused, dropped, still starting, no address yet) is away', () => {
    for (const code of ['ConnectionRefused', 'ECONNREFUSED', 'ECONNRESET', 'DaemonStarting', 'NoDaemonForHome'])
      expect(waitFailureOf(withFields('Error', { code }))).toBe('away');
    expect(waitFailureOf(new Error('x', { cause: { code: 'ConnectionRefused' } }))).toBe('away');
  });

  test('a look that timed out, and any 503, is away: the daemon is there but not serving yet', () => {
    expect(waitFailureOf(withFields('TimeoutError', {}))).toBe('away');
    expect(waitFailureOf(withFields('DaemonRefusal', { status: 503, code: 'admission_unavailable' }))).toBe('away');
  });

  test('the daemon’s own answers keep their meaning: 401, 404 and 409 are the caller’s to see', () => {
    for (const status of [401, 403, 404, 409, 500])
      expect(waitFailureOf(withFields('DaemonRefusal', { status }))).toBeUndefined();
  });

  test('the client’s machine-updated refusal is told apart from a lost daemon, and anything else is not a failure of the machine', () => {
    expect(waitFailureOf(withFields('MachineUpdatedError', { code: 'machine_updated', exitCode: 69 }))).toBe('updated');
    expect(waitFailureOf(withFields('ShellError', { exitCode: 1 }))).toBeUndefined();
    expect(waitFailureOf(new Error('no such ferret'))).toBeUndefined();
    expect(waitFailureOf('plain text')).toBeUndefined();
  });
});
