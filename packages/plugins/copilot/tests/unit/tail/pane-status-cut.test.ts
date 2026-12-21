import { describe, expect, it } from 'bun:test';
import { RUNNER_LOOK_STATUS_BYTES, RUNNER_LOOK_STATUS_LINES } from '@ferretry/core-ferrets/contract';
import { look, screen } from './support.ts';

/** What the turn watch hands the tail: the last lines of the masked frame, as `RunnerLook.status` holds them. */
const status = (frame: string): string => {
  const lines = frame.replaceAll('\r\n', '\n').split('\n').slice(-RUNNER_LOOK_STATUS_LINES).join('\n');
  return lines.length > RUNNER_LOOK_STATUS_BYTES ? lines.slice(-RUNNER_LOOK_STATUS_BYTES) : lines;
};

describe('Copilot pane reading over the turn watch’s status cut', () => {
  it('reads every recorded screen the same from its last 25 lines (it reads only the footer)', () => {
    for (const name of ['done', 'filled', 'idle', 'start', 'trust', 'working']) {
      const whole = screen(name);
      expect<unknown>([name, look(status(whole)).registers]).toEqual([name, look(whole).registers]);
    }
  });
});
