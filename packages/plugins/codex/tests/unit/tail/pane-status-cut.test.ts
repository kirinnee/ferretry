import { describe, expect, it } from 'bun:test';
import { RUNNER_LOOK_STATUS_BYTES, RUNNER_LOOK_STATUS_LINES } from '@ferretry/core-ferrets/contract';
import { AT, pane } from './support.ts';
import { paneRegisters } from '../../../tail/lib/pane.ts';

/** What the turn watch hands the tail: the last lines of the masked frame, as `RunnerLook.status` holds them. */
const status = (frame: string): string => {
  const lines = frame.replaceAll('\r\n', '\n').split('\n').slice(-RUNNER_LOOK_STATUS_LINES).join('\n');
  return lines.length > RUNNER_LOOK_STATUS_BYTES ? lines.slice(-RUNNER_LOOK_STATUS_BYTES) : lines;
};

describe('Codex pane reading over the turn watch’s status cut', () => {
  it('reads every recorded approval screen as an approval from its last 25 lines', () => {
    for (const name of [
      'codex-0.145.0-shell.txt',
      'codex-0.145.0-patch.txt',
      'codex-0.156.1-shell.txt',
      'codex-0.156.1-patch.txt',
      'codex-0.164.0-shell.txt',
      'codex-0.164.0-patch.txt',
    ]) {
      const whole = pane(name);
      const cut = paneRegisters(status(whole), AT);
      expect<unknown>([name, cut]).toEqual([
        name,
        [{ register: 'turn', value: { state: 'waiting_approval', since: AT } }],
      ]);
      expect<unknown>([name, cut]).toEqual([name, paneRegisters(whole, AT)]);
    }
  });
});
