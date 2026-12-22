import type { DoctorFinding } from '@ferretry/kernel/contract';
import type { SelfWatchRead } from './sweep-silence.ts';

/**
 * The doctor row for Warden watching its own sweep. `undefined` is NO ROW: the sweep loop was not armed yet, so there is nothing to
 * judge. A hung, silent or failing sweep fails the row with the same sentence the status shows; a late daemon only warns, since
 * Warden is waiting on the daemon and not the other way round.
 */
export function selfWatchFinding(read: SelfWatchRead): DoctorFinding | undefined {
  if (!read.armed) return undefined;
  const sentence = read.sentence ?? 'Warden\u2019s sweep is not running as it should.';
  switch (read.state) {
    case 'ok':
      return { state: 'ok', detail: 'Warden\u2019s sweeps are running' };
    case 'overloaded':
      return {
        state: 'warn',
        detail: sentence,
        fix: 'wait for the daemon to catch up; restart it if it stays this slow',
      };
    default:
      return { state: 'fail', detail: sentence, fix: 'restart the daemon if it stays' };
  }
}
