import { describe, it } from 'bun:test';
import should from 'should';
import { dialogWordsOf } from '../../daemon/lib/dialog-words.ts';

/** The words a rule reads for a tool-permission prompt: none for a question the message box holds back (no key is chosen for it). */
const REQUEST = { id: 'abcdef0123456789', harness: 'claude', tool: 'Bash', question: 'Do you want to proceed?' };

describe('the words of a tool-permission prompt, for the clearer', () => {
  it('are the question and the tool for an ordinary prompt', () => {
    should(dialogWordsOf({ permissionRequest: REQUEST })).eql({
      id: 'abcdef0123456789',
      harness: 'claude',
      kind: 'permission',
      title: 'Do you want to proceed?',
      body: 'Bash',
      options: [],
    });
  });

  it('are none for a question the message box holds back', () => {
    should(dialogWordsOf({ permissionRequest: { ...REQUEST, blockedBy: 'text-in-box' } })).be.undefined();
  });
});
