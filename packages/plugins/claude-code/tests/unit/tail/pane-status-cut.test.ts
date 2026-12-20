import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { RUNNER_LOOK_STATUS_BYTES, RUNNER_LOOK_STATUS_LINES } from '@ferretry/core-ferrets/contract';
import { InstantSchema } from '@ferretry/std';
import { paneRegisters } from '../../../tail/lib/pane.ts';
import { pane } from './support.ts';

const AT = InstantSchema.parse('2026-12-20T09:00:00.000Z');
/** What the turn watch hands the tail: the last lines of the masked frame, as `RunnerLook.status` holds them. */
const status = (frame: string): string => {
  const lines = frame.replaceAll('\r\n', '\n').split('\n').slice(-RUNNER_LOOK_STATUS_LINES).join('\n');
  return lines.length > RUNNER_LOOK_STATUS_BYTES ? lines.slice(-RUNNER_LOOK_STATUS_BYTES) : lines;
};
const dir = join(import.meta.dir, '../../fixtures/permission-prompts');

describe('Claude Code pane reading over the turn watch’s status cut', () => {
  it('reads every recorded permission prompt as an approval from its last 25 lines', () => {
    const names = readdirSync(dir);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const whole = pane(`permission-prompts/${name}`);
      expect([name, paneRegisters(status(whole), AT)]).toEqual([name, paneRegisters(whole, AT)]);
      expect([name, paneRegisters(status(whole), AT)[0]?.register]).toEqual([name, 'turn']);
    }
  });
});
