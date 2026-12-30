/** WHAT A PULL REQUEST PAGE SAYS TO THE APP'S OWN QUOTE BUTTON: its reference, or nothing when the reference cannot be written. */
import { describe, expect, it } from 'bun:test';
import { pullQuoteSource } from '../../../app/features/pr-page/pull-quote-source.ts';
import { NOT_AN_ORDER } from '../../../app/lib/quoted-words.ts';

describe('the source of a pull request page part', () => {
  it("names the pull request by its reference and says the words are GitHub's, not an order", () => {
    expect(pullQuoteSource('daemon-1', { owner: 'octo', name: 'demo' }, 7)).toEqual({
      daemon: 'daemon-1',
      token: '%pull:octo/demo#7',
      note: NOT_AN_ORDER,
    });
  });

  it('says nothing for a repository the grammar cannot write: no name is made up', () => {
    expect(pullQuoteSource('daemon-1', { owner: 'octo', name: 'a demo' }, 7)).toBeUndefined();
  });
});
