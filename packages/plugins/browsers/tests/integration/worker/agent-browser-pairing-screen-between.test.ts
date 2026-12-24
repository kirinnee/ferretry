import { describe, it } from 'bun:test';
import { PAIRING_SCREEN_REFUSAL } from '@ferretry/std/pairing-screen';
import { DOCUMENT_REPLACED_REFUSAL } from '../../../daemon/pages/pairing-screen-guard.ts';
import should from 'should';
import type { BrowserToolCall } from '../../../contract/wire/tool-call.ts';
import { base, FAKE_CODE, pairingScreenWorld, site } from '../../support/pairing-screen-world.ts';

/**
 * A PAGE SHOWING A LIVE PAIRING CODE, IN A REAL HEADLESS CHROME (docs/pairing.md, "Never show it to an agent"), PART THREE:
 * what happens BETWEEN the two looks of a call — a frame that has not answered yet, and pages that swap foreign frames. Part
 * four (`agent-browser-pairing-screen-swap.test.ts`) swaps a frame to the pair screen and back. The
 * world is `support/pairing-screen-world.ts`. No code of this daemon is ever live here: the case is a code that ANOTHER
 * machine minted and the app shows, which the daemon's own record cannot say.
 */
const { call, open } = pairingScreenWorld();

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

  it('should tell a ferret the truth on an ordinary redirect of the app page, with no code anywhere, and answer the next read', async () => {
    // Arrange
    await open('redirect', `${base}/redirects`);

    // Act — the wait is for a word of the page the redirect brings in
    const waited = await call({ tool: 'browser.wait_for', name: 'redirect', text: 'hello', timeoutMs: 5_000 });
    const next = await call({ tool: 'browser.read', name: 'redirect' });

    // Assert — its OWN sentence: no code was shown, so nothing is said of one, and nothing was read
    should(waited.error).equal(DOCUMENT_REPLACED_REFUSAL);
    should(waited.error).not.equal(PAIRING_SCREEN_REFUSAL);
    should(next.error).be.undefined();
    should(next.text).containEql('hello');
  }, 60_000);

  it('should never refuse with the pairing sentence a page that swaps FOREIGN frames every 60 ms (another check, of sensitive fields, may)', async () => {
    // Arrange — opened under foreign.localhost (Chrome resolves it to this machine): every spelling of loopback is the app's, this one is not
    await open('foreign', `http://foreign.localhost:${String(site.port)}/foreign-swap`);
    const refusals: (string | undefined)[] = [];

    // Act
    for (let index = 0; index < 10; index++) {
      const answer = await call({ tool: 'browser.read', name: 'foreign', mode: 'snapshot' });
      if (answer.error !== undefined) refusals.push(answer.error);
    }

    // Assert — a frame that changes while a read inspects the page is refused by an older check, with its own words; the
    // document counter never is the reason, because no app origin is in the group.
    should(refusals.filter(refusal => refusal === PAIRING_SCREEN_REFUSAL || refusal === DOCUMENT_REPLACED_REFUSAL)).eql(
      [],
    );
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
    should(refusals.filter(refusal => refusal === PAIRING_SCREEN_REFUSAL || refusal === DOCUMENT_REPLACED_REFUSAL)).eql(
      [],
    );
    should(answered).be.above(7);
  }, 120_000);
});
