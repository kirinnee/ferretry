import { describe, it } from 'bun:test';
import { PAIRING_SCREEN_REFUSAL } from '@ferretry/std/pairing-screen';
import should from 'should';
import type { BrowserToolCall } from '../../../contract/wire/tool-call.ts';
import { base, FAKE_CODE, pairingScreenWorld, site } from '../../support/pairing-screen-world.ts';

/**
 * A PAGE SHOWING A LIVE PAIRING CODE, IN A REAL HEADLESS CHROME (docs/pairing.md, "Never show it to an agent"), PART THREE:
 * what happens BETWEEN the two looks of a call — a frame that has not answered yet, and a document that comes and goes. The
 * world is `support/pairing-screen-world.ts`. No code of this daemon is ever live here: the case is a code that ANOTHER
 * machine minted and the app shows, which the daemon's own record cannot say.
 */
const { call, open } = pairingScreenWorld();

/** How long the swapped-frame page is read: the whole file stays inside the time its tier is given. */
const SWAP_BUDGET_MS = 30_000;

describe('the agent browser, in a real Chrome, between the two looks of a call', () => {
  it('should answer a read before a slow frame has a document without the code, and refuse all four once it has', async () => {
    // Arrange — `browser.open` returns at domcontentloaded, before the frame's document is there
    await call({ tool: 'browser.open', name: 'late', url: `${base}/late-frame` });
    try {
      // Act — the frame answers 4 s late
      const early = await call({ tool: 'browser.read', name: 'late' });
      await call({ tool: 'browser.wait_for', name: 'late', load: 'load' });

      // Assert — whatever the early read was (answered or refused), it did not hold the code
      should(early.text ?? '').not.containEql(FAKE_CODE);
      for (const request of [
        { tool: 'browser.read', name: 'late' },
        { tool: 'browser.read', name: 'late', mode: 'snapshot' },
        { tool: 'browser.screenshot', name: 'late' },
        { tool: 'browser.pdf', name: 'late' },
      ] satisfies BrowserToolCall[]) {
        const answer = await call(request);
        should(answer.error).equal(PAIRING_SCREEN_REFUSAL);
        should(answer.picture).be.undefined();
      }
    } finally {
      // The marked page left open would refuse every page after it on this origin.
      await call({ tool: 'browser.close', name: 'late' });
    }
  }, 60_000);

  it('should hand over no answer that holds the code when a frame swaps between a plain page and the pair screen every 60 ms', async () => {
    // Arrange
    await open('swap', `${base}/swap`);
    const held: string[] = [];
    let refused = 0;
    let answered = 0;
    const until = Date.now() + SWAP_BUDGET_MS;

    // Act — a code that comes and goes between a read's two looks takes its marker and its count with it. A read of a page
    // that reloads a frame every 60 ms takes about a second, so the loop is bounded by time, not by a count.
    while (Date.now() < until) {
      const answer = await call({ tool: 'browser.read', name: 'swap', mode: 'snapshot' });
      if (answer.error === PAIRING_SCREEN_REFUSAL) refused += 1;
      else if (answer.error === undefined) answered += 1;
      if ((answer.text ?? '').includes(FAKE_CODE)) held.push(answer.text ?? '');
    }

    // Assert
    should(held).eql([]);
    should(refused + answered).be.above(10);
    should(refused).be.above(0);
  }, 120_000);

  it('should never refuse with the pairing sentence a page that swaps FOREIGN frames every 60 ms (another check, of sensitive fields, may)', async () => {
    // Arrange — opened under foreign.localhost (Chrome resolves it to this machine): every spelling of loopback is the app's, this one is not
    await open('foreign', `http://foreign.localhost:${String(site.port)}/foreign-swap`);
    const refusals: (string | undefined)[] = [];

    // Act
    for (let index = 0; index < 15; index++) {
      const answer = await call({ tool: 'browser.read', name: 'foreign', mode: 'snapshot' });
      if (answer.error !== undefined) refusals.push(answer.error);
    }

    // Assert — a frame that changes while a read inspects the page is refused by an older check, with its own words; the
    // document counter never is the reason, because no app origin is in the group.
    should(refusals.filter(refusal => refusal === PAIRING_SCREEN_REFUSAL)).eql([]);
  }, 120_000);

  it('should answer most reads of a page that swaps FOREIGN frames slowly (every 1.5 s), and refuse none with the pairing sentence', async () => {
    // Arrange
    await open('foreign-slow', `http://foreign.localhost:${String(site.port)}/foreign-swap?every=1500`);
    const refusals: (string | undefined)[] = [];
    let answered = 0;

    // Act
    for (let index = 0; index < 15; index++) {
      const answer = await call({ tool: 'browser.read', name: 'foreign-slow', mode: 'snapshot' });
      if (answer.error !== undefined) refusals.push(answer.error);
      else answered += 1;
    }

    // Assert — documents were replaced between looks of some of these reads, and none of them was refused for it
    should(refusals.filter(refusal => refusal === PAIRING_SCREEN_REFUSAL)).eql([]);
    should(answered).be.above(7);
  }, 120_000);
});
