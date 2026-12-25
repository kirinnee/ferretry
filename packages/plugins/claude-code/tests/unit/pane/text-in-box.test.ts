import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'bun:test';
import should from 'should';
import { parsePermissionPrompt, permissionAnswerKeys } from '../../../daemon/lib/pane/permission-prompt.ts';

/**
 * A QUESTION WHILE THE MESSAGE BOX HOLDS UNSENT TEXT. Claude draws its own footer ("Send or clear your message to answer")
 * directly under the choices, and Escape — which is how a Deny is sent — would go into the person's half-written text. So the
 * request carries `blockedBy: 'text-in-box'` and takes no key at all. Known ONLY by that footer row directly under the choices.
 * The frame is real Claude Code 2.1.353; the words in it are made up.
 */
const FRAME = readFileSync(
  join(import.meta.dir, '../../fixtures/mcp-questions/claude-2.1.353-text-in-box.txt'),
  'utf8',
);
const FOOTER = 'Send or clear your message to answer · ctrl+s to stash';
const rows = FRAME.split('\n');
const footerAt = rows.findIndex(row => row.includes(FOOTER));
const boxAt = rows.findIndex(row => row.includes('my half written note'));

describe('a question with text in the message box', () => {
  it('is read, with the reason, and its choices as drawn', () => {
    const request = parsePermissionPrompt(FRAME);
    should(request).match({
      tool: 'Bash',
      action: 'run',
      what: 'git status',
      question: 'Do you want to proceed?',
      blockedBy: 'text-in-box',
    });
    should(request?.options.map(option => option.label)).eql(['Yes', 'No']);
    // Claude draws no cursor on its rows while the box has the focus: nothing is guessed.
    should(request?.selected).be.undefined();
  });

  it('is the ordinary question, with its own id, once the box is cleared', () => {
    const cleared = rows.filter((_, index) => index !== footerAt && index !== boxAt).join('\n');
    const request = parsePermissionPrompt(cleared);
    should(request).not.be.undefined();
    should(request?.blockedBy).be.undefined();
    should(request?.id).not.equal(parsePermissionPrompt(FRAME)?.id);
  });

  it('is not this case when the footer’s words are typed INTO the box: that composer still says the agent is idle', () => {
    const typed = rows
      .map((row, index) => (index === boxAt ? `❯ ${FOOTER}` : index === footerAt ? '' : row))
      .join('\n');
    should(parsePermissionPrompt(typed)).be.undefined();
  });

  it('is not this case when the footer is not the row directly under the choices', () => {
    const apart = rows.map((row, index) => (index === footerAt ? `  something else\n  ${FOOTER}` : row)).join('\n');
    should(parsePermissionPrompt(apart)).be.undefined();
  });

  it('is not this case when a command printed the footer’s words above the choices, and the box is a plain composer', () => {
    const printed = rows
      .filter((_, index) => index !== footerAt)
      .map(row => (row.trim() === 'git status' ? ` echo "${FOOTER}"` : row))
      .join('\n');
    should(parsePermissionPrompt(printed)).be.undefined();
  });

  it('takes no key at all: not a choice, not Deny (its Escape would go into the box)', () => {
    const request = parsePermissionPrompt(FRAME) as NonNullable<ReturnType<typeof parsePermissionPrompt>>;
    should(permissionAnswerKeys(request, { kind: 'deny' })).be.undefined();
    should(permissionAnswerKeys(request, { kind: 'choice', number: 1 })).be.undefined();
    should(permissionAnswerKeys(request, { kind: 'choice', number: 2 })).be.undefined();
    // The same words with the box cleared answer as always.
    const cleared = parsePermissionPrompt(
      rows.filter((_, index) => index !== footerAt && index !== boxAt).join('\n'),
    ) as NonNullable<ReturnType<typeof parsePermissionPrompt>>;
    should(permissionAnswerKeys(cleared, { kind: 'deny' })).eql({ moves: [], confirm: 'Escape' });
  });
});
