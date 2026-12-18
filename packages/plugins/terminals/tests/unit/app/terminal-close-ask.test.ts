import { describe, expect, test } from 'bun:test';
import { terminalCloseAsk } from '../../../app/lib/terminal-close-ask.ts';
import { terminalView } from '../../support/app/terminal-deck.ts';

const ID = 'a1b2c3d4e5f6';

describe('terminalCloseAsk', () => {
  test.each([
    ['an idle shell closes at once', {}, false, undefined],
    [
      'a shell that ended closes at once even if it was in use',
      { inUse: { by: 'ferret', name: 'Kit' } },
      true,
      undefined,
    ],
  ] as const)('%s', (_name, patch, ended, expected) => {
    expect(terminalCloseAsk(terminalView(ID, patch), ended)).toBe(expected);
  });

  test('names the ferret using the shell', () => {
    const ask = terminalCloseAsk(terminalView(ID, { title: 'build', inUse: { by: 'ferret', name: 'Kit' } }), false);
    expect(ask).toEqual({
      key: ID,
      title: 'Close build?',
      message: 'Kit is using this terminal. Closing stops its command.',
    });
  });

  test('names the job the shell is running', () => {
    const ask = terminalCloseAsk(terminalView(ID, { inUse: { by: 'job', name: 'vim' } }), false);
    expect(ask?.message).toBe('vim is running in this terminal. Closing stops it.');
  });
});
