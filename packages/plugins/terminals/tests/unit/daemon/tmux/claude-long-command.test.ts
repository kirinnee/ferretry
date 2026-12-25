import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { parsePermissionPrompt, permissionAnswerKeys } from '../../../../daemon/lib/tmux/permission-prompt.ts';

/**
 * Real Claude Code 2.1.353 screens (made-up text) for a command of 380, 440, 570 and 1500 characters and of 40 lines, at 45 and
 * 100 columns. Claude's own box shows the whole command; when the box is taller than the pane it says "↑ N more lines" under the
 * choices and part of the dialog is out of sight. Only a short command read whole keeps an Allow.
 */
const DIR = join(import.meta.dir, '../../../fixtures/claude-2.1.353-long');
const frame = (name: string): string => readFileSync(join(DIR, `${name}.txt`), 'utf8');
const NAMES = ['1500', '380', '40lines', '440', '570', 'short'].flatMap(length => [`${length}-100`, `${length}-45`]);

describe('Claude 2.1.353: a long command', () => {
  it('has all 12 recorded screens', () => {
    should(NAMES).have.length(12);
  });

  for (const name of NAMES) {
    const whole = name.startsWith('380-') || name.startsWith('440-') || name.startsWith('short-');
    it(`${name}: ${whole ? 'is read whole, with its Allow' : 'can only be denied'}`, () => {
      const request = parsePermissionPrompt(frame(name));
      should(request).not.be.undefined();
      if (request === undefined) return;
      should(request.action).equal('run');
      const allow = permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'choice', number: 1 });
      if (whole) {
        should(request.what).startWith('echo ');
        should(allow).not.be.undefined();
      } else {
        should(request.what).be.undefined();
        should(allow).be.undefined();
      }
      should(permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'deny' })).not.be.undefined();
    });
  }

  it('says "↑ N more lines" is a mark of a dialog partly out of sight, whatever the command length', () => {
    const tall = frame('1500-45');
    should(tall).containEql('more lines');
    should(parsePermissionPrompt(tall)?.what).be.undefined();
    const small = frame('380-100').replace(' tab to amend', ' ↑ 3 more lines\n tab to amend');
    should(parsePermissionPrompt(small)?.what).be.undefined();
  });
});
