import { describe, expect, test } from 'bun:test';
import { promptLeft } from '../../../../daemon/lib/tmux/prompt-left.ts';

const failure = (deliveryFailure: unknown) => Object.assign(new Error('x'), { deliveryFailure });

describe('what a failed first prompt left', () => {
  test.each([
    { kind: 'not_ready', why: 'busy' },
    { kind: 'composer_occupied', draft: 'mine' },
    { kind: 'composer_unreadable' },
  ])('nothing was typed, so it may be sent: $kind', deliveryFailure => {
    expect(promptLeft(failure(deliveryFailure))).toBe('not-typed');
  });

  test.each([
    ['typed and unconfirmed', failure({ kind: 'unconfirmed', stranded: false })],
    ['typed and stranded', failure({ kind: 'unconfirmed', stranded: true })],
    ['an error that says nothing about keys', new Error('tmux went away')],
    ['a kind nobody knows', failure({ kind: 'lost' })],
  ])('nobody knows, so it is never sent by itself: %s', (_name, error) => {
    expect(promptLeft(error)).toBe('unknown');
  });
});
