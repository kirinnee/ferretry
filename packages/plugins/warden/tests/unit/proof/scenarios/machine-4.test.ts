import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { fakeAsks } from '../../../support/asks.ts';
import { expectOwnerHeard, none, OwnerSink } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case machine-4, "Endless page read" (site-warden machine.mdx). Test: "a list whose next page repeats. Stopped at the
 * limit." Every read of the Asks board walks it page by page and gives up after 20 pages (`findAll`), so a "next" that
 * never moves ends the read with a refusal instead of hanging the sweep. The owner hears nothing of it.
 */

/** An Asks board whose list never ends: every page is empty and its "next" is the same cursor again. */
function endlessBoard(): { readonly asks: AsksApiV2; readonly pages: () => number } {
  let pages = 0;
  const asks = fakeAsks();
  return {
    pages: () => pages,
    asks: {
      ...asks,
      find: async () => {
        pages += 1;
        // the real store refuses a cursor it did not mint, so the page shape comes from a real first page
        return { ...(await asks.find({ in: 'machine', state: ['open'], limit: 1 })), next: 'same' };
      },
    },
  };
}

proofScenario('machine-4', 'a list whose next page repeats', () => {
  proofTest('should stop the read at the page limit and tell the owner nothing', async () => {
    // Arrange
    const board = endlessBoard();
    const sink = new OwnerSink();

    // Act
    const read = sink.fromAsks(board.asks);

    // Assert
    await should(read).be.rejectedWith(/more than 4000 asks match one query/);
    should(board.pages()).equal(20);
    expectOwnerHeard(sink, none());
  });
});
