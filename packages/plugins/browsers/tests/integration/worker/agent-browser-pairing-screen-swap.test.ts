import { describe, it } from 'bun:test';
import { PAIRING_SCREEN_REFUSAL } from '@ferretry/std/pairing-screen';
import { DOCUMENT_REPLACED_REFUSAL } from '../../../daemon/pages/pairing-screen-guard.ts';
import should from 'should';
import { base, FAKE_CODE, pairingScreenWorld } from '../../support/pairing-screen-world.ts';

/**
 * A PAGE SHOWING A LIVE PAIRING CODE, IN A REAL HEADLESS CHROME (docs/pairing.md, "Never show it to an agent"), PART FOUR:
 * a document that comes AND goes between the two looks of a call. No code of this daemon is ever live here: the case is a code
 * that ANOTHER machine minted and the app shows, which the daemon's own record cannot say. Part three is
 * `agent-browser-pairing-screen-between.test.ts`; the world is `support/pairing-screen-world.ts`.
 */
const { call, open } = pairingScreenWorld();

/** How long the swapped-frame page is read: the file stays inside the 30 s a test file may take. */
const SWAP_BUDGET_MS = 20_000;
/** The fewest looks that say anything. A machine that is too full for them inside the budget gets more time, up to {@link SWAP_LONGEST_MS}. */
const FEWEST_LOOKS = 11;
/** The end of the looking in any case: a browser that is gone answers at once and never counts as a look. */
const SWAP_LONGEST_MS = 90_000;

describe('the agent browser, in a real Chrome, on a page whose frame comes and goes between the looks', () => {
  it('should hand over no answer that holds the code when a frame swaps between a plain page and the pair screen every 60 ms', async () => {
    // Arrange
    await open('swap', `${base}/swap`);
    const held: string[] = [];
    let refused = 0;
    let answered = 0;
    const started = Date.now();
    const looking = () => {
      const spent = Date.now() - started;
      return spent < SWAP_BUDGET_MS || (refused + answered < FEWEST_LOOKS && spent < SWAP_LONGEST_MS);
    };

    // Act — a code that comes and goes between a read's two looks takes its marker and its count with it. The loop is bounded
    // by time, not by a count, but goes on while it has not looked often enough: a slow machine is not a finding.
    while (looking()) {
      const answer = await call({ tool: 'browser.read', name: 'swap', mode: 'snapshot' });
      // either sentence is a refusal that holds nothing: the pairing one, or "a new document loaded during this call"
      if (answer.error === PAIRING_SCREEN_REFUSAL || answer.error === DOCUMENT_REPLACED_REFUSAL) refused += 1;
      else if (answer.error === undefined) answered += 1;
      if ((answer.text ?? '').includes(FAKE_CODE)) held.push(answer.text ?? '');
    }

    // Assert
    should(held).eql([]);
    should(refused + answered).be.aboveOrEqual(FEWEST_LOOKS);
    should(refused).be.above(0);
  }, 120_000);
});
