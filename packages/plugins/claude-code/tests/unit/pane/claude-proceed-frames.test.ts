import { describe, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { parsePermissionPrompt, permissionAnswerKeys } from '../../../daemon/lib/pane/permission-prompt.ts';

/**
 * Real Claude Code 2.1.358 screens of "Do you want to proceed?" for a shell command of 200, 722, 820 (one line and many) and 1842 letters (made-up
 * words, a made-up folder), each as the pane's VISIBLE rows at 80x24 (a new ferret's pane), 80x50 and 160x45. Only the 200-letter command is read whole and keeps
 * its Allow; every cut one (the upper dotted rule gone, "↑ N more lines" under the choices, or a command past our own limit) can only be denied: a reader
 * that took answer 2, which repeats the BEGINNING of the command, for the command itself would give a yes to a command with its start gone.
 */
const DIR = join(import.meta.dir, '../../fixtures/claude-2.1.358-proceed');
const frame = (name: string): string => readFileSync(join(DIR, `${name}.txt`), 'utf8');
const NAMES = readdirSync(DIR)
  .map(file => file.slice(0, -'.txt'.length))
  .sort();

describe('Claude 2.1.358: "Do you want to proceed?" for a command of 200 to 1842 letters', () => {
  it('has all 18 recorded screens', () => {
    should(NAMES).have.length(18);
  });

  for (const name of NAMES) {
    const whole = name.startsWith('200-');
    it(`${name}: ${whole ? 'is read whole, with its Allow' : 'is not read whole, and can only be denied'}`, () => {
      const request = parsePermissionPrompt(frame(name));
      should(request).not.be.undefined();
      if (request === undefined) return;
      should(request.action).equal('run');
      const allow = permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'choice', number: 1 });
      if (whole) {
        should(request.what).startWith("echo 'bed 1 gets 3 tulips'");
        should(allow).not.be.undefined();
      } else {
        should(request.what).be.undefined();
        should(allow).be.undefined();
      }
      should(permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'deny' })).not.be.undefined();
    });
  }
});
