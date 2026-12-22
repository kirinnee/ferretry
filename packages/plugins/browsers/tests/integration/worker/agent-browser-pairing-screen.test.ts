import { describe, it } from 'bun:test';
import { join } from 'node:path';
import { APP_EVAL_REFUSAL, PAIRING_SCREEN_REFUSAL } from '@ferretry/std/pairing-screen';
import should from 'should';
import { nodeStagedFiles } from '../../../daemon/tools/adapters/staged-files.ts';
import { SurfaceControl } from '../../../daemon/tools/control.ts';
import { rootFiles } from '../../../daemon/tools/files.ts';
import { BrowserTools } from '../../../daemon/tools/service.ts';
import type { BrowserToolCall } from '../../../contract/wire/tool-call.ts';
import { browserKernel } from '../../support/kernel.ts';
import {
  agent,
  base,
  browser,
  chromeEndpoint,
  FAKE_CODE,
  site,
  MINUTE,
  pairingScreenWorld,
  root,
} from '../../support/pairing-screen-world.ts';
import { wallClock } from '../../support/wall-clock.ts';
import { workRoots } from '../../support/work-root.ts';

/**
 * A PAGE SHOWING A LIVE PAIRING CODE, IN A REAL HEADLESS CHROME (docs/pairing.md, "Never show it to an agent"), PART ONE:
 * the marker, the waits that a code interrupts, the frame and a page that deletes its own marker. Part two is
 * `agent-browser-pairing-screen-rest.test.ts`; the world both stand on is `support/pairing-screen-world.ts`, and the
 * pair is split only so each file stays inside the 30 s limit.
 */
const { call, handedOver, pairing } = pairingScreenWorld();

describe('the agent browser, in a real Chrome, on a page showing a live pairing code', () => {
  it('D-07 refuses an unknown-origin pairing document in a real cross-process iframe after replaceState', async () => {
    // localhost and 127.0.0.1 are different sites. The daemon knows neither as its app for this case.
    const unknownTools = new BrowserTools({
      browser,
      control: new SurfaceControl(
        { publish: async () => undefined, history: async () => [] },
        { now: () => Date.now() },
      ),
      kernel: browserKernel().kernel,
      policy: { allows: async () => true },
      files: rootFiles(
        workRoots(join(root, 'work'), join(root, 'work', '.fy')),
        nodeStagedFiles(join(root, 'upload'), wallClock()),
      ),
      binaryName: 'fy',
      protection: {
        now: () => Date.now(),
        appOrigins: () => new Set(['https://known.example.test']),
        liveSince: () => false,
      },
    });
    await unknownTools.call(agent, { tool: 'browser.open', name: 'cross-linked', url: `${base}/cross-linked` });
    await new Promise(resolve => setTimeout(resolve, 500));
    // Prove Chrome made an OOPIF, rather than merely assuming that a different origin did.
    const targets = (await fetch(`${chromeEndpoint}/json/list`).then(response => response.json())) as {
      type: string;
      url: string;
    }[];
    should(
      targets.some(target => target.type === 'iframe' && target.url === `http://localhost:${String(site.port)}/linked`),
    ).be.true();
    // The person's display stays outside the agent guard, even while the linked document is live.
    const person = await browser.act('s1', { action: 'screenshot' });
    should('result' in person && 'screenshotBase64' in person.result).be.true();
    for (const request of [
      { tool: 'browser.read', name: 'cross-linked' },
      { tool: 'browser.screenshot', name: 'cross-linked' },
    ] satisfies BrowserToolCall[]) {
      const answer = await unknownTools.call(agent, request).then(
        () => 'content escaped',
        error => (error as Error).message,
      );
      should(answer).equal(PAIRING_SCREEN_REFUSAL);
    }
    // A real new document in that same OOPIF ends the linked identity; changing its URL alone did not.
    await browser.act('s1', { action: 'click', selector: '#replace' });
    await new Promise(resolve => setTimeout(resolve, 100));
    const replaced = await unknownTools.call(agent, { tool: 'browser.screenshot', name: 'cross-linked' });
    should(replaced.picture).not.be.undefined();
    await unknownTools.call(agent, { tool: 'browser.close', name: 'cross-linked' });
  }, 60_000);

  it('should refuse every read, picture, script, log and content wait of a marked page, and hand over no content', async () => {
    // Arrange
    await call({ tool: 'browser.open', name: 'pair', url: `${base}/pair` });
    const reads: BrowserToolCall[] = [
      { tool: 'browser.read', name: 'pair' },
      { tool: 'browser.read', name: 'pair', mode: 'snapshot' },
      { tool: 'browser.read', name: 'pair', mode: 'a11y' },
      { tool: 'browser.read', name: 'pair', selector: '#code' },
      { tool: 'browser.screenshot', name: 'pair' },
      { tool: 'browser.highlight', name: 'pair', selector: '#code' },
      { tool: 'browser.pdf', name: 'pair' },
      { tool: 'browser.eval', name: 'pair', function: '() => document.body.innerText' },
      { tool: 'browser.console', name: 'pair' },
      { tool: 'browser.network', name: 'pair', action: 'list' },
      { tool: 'browser.wait_for', name: 'pair', text: FAKE_CODE },
      { tool: 'browser.wait_for', name: 'pair', textGone: FAKE_CODE },
      { tool: 'browser.wait_for', name: 'pair', selector: '#code' },
    ];

    for (const request of reads) {
      // Act
      const answer = await call(request);

      // Assert
      should(answer.error).equal(PAIRING_SCREEN_REFUSAL);
      should(answer.picture).be.undefined();
    }

    // Act — leaving still works, and so does a wait that reads nothing of the page
    const timed = await call({ tool: 'browser.wait_for', name: 'pair', time: 100 });
    const away = await call({ tool: 'browser.navigate', name: 'pair', url: `${base}/plain` });
    const closed = await call({ tool: 'browser.close', name: 'pair' });

    // Assert
    should(timed.error).be.undefined();
    should(away.error).be.undefined();
    should(closed.error).be.undefined();
  }, 60_000);

  it('P1-2/3: should discard a content wait that was running when the marker arrived, and show none of what it read', async () => {
    // Arrange — the page is plain until 1.5 s after it loads; the wait is admitted at once and runs 3 s
    await call({ tool: 'browser.open', name: 'late', url: `${base}/dyn?showAt=1500` });

    // Act
    const answer = await call({ tool: 'browser.wait_for', name: 'late', text: 'never there', timeoutMs: 3_000 });

    // Assert
    should(answer.error).equal(PAIRING_SCREEN_REFUSAL);
    // It is refused afterwards too: the page is marked now.
    should((await call({ tool: 'browser.read', name: 'late' })).error).equal(PAIRING_SCREEN_REFUSAL);
    await call({ tool: 'browser.close', name: 'late' });
  }, 60_000);

  it('P1-3: should discard a content wait that ran while a code came and went (no marker left, but a code was shown)', async () => {
    // Arrange — shown at 1 s, gone at 2 s; the wait runs from the start to 3.5 s
    await call({ tool: 'browser.open', name: 'blink', url: `${base}/dyn?showAt=1000&hideAt=2000` });

    // Act
    const answer = await call({ tool: 'browser.wait_for', name: 'blink', text: 'never there', timeoutMs: 3_500 });
    // the wait can end early (it is refused the moment the code shows); let the page finish its blink
    await call({ tool: 'browser.wait_for', name: 'blink', time: 2_000 });
    const after = await call({ tool: 'browser.read', name: 'blink' });

    // Assert
    should(answer.error).equal(PAIRING_SCREEN_REFUSAL);
    // The code is gone from the page again, so a fresh read is the page as it is now.
    should(after.error).be.undefined();
    should(after.text).containEql('idle');
    await call({ tool: 'browser.close', name: 'blink' });
  }, 60_000);

  it('P1-4: should refuse a page whose same-origin frame shows the code', async () => {
    // Arrange
    await call({ tool: 'browser.open', name: 'framed', url: `${base}/framed` });

    for (const request of [
      { tool: 'browser.read', name: 'framed' },
      { tool: 'browser.screenshot', name: 'framed' },
      // a marked group: the marker is the first thing asked, so this is the pairing sentence (and the script never runs)
      {
        tool: 'browser.eval',
        name: 'framed',
        function: '() => document.getElementById("f").contentDocument.body.innerText',
      },
    ] satisfies BrowserToolCall[]) {
      // Act
      const answer = await call(request);

      // Assert
      should(answer.error).equal(PAIRING_SCREEN_REFUSAL);
    }
    await call({ tool: 'browser.close', name: 'framed' });
  }, 60_000);

  it('P1-1: should still refuse every read while the DAEMON says a code is live, when the page deleted its own marker', async () => {
    // Arrange — the page shows the code and its script removes the marker and the count; the daemon minted a code
    await call({ tool: 'browser.open', name: 'forged', url: `${base}/forged` });
    pairing.open('forged-1', Date.now() + 2 * MINUTE);

    for (const request of [
      { tool: 'browser.read', name: 'forged' },
      { tool: 'browser.screenshot', name: 'forged' },
      { tool: 'browser.pdf', name: 'forged' },
      { tool: 'browser.read', name: 'forged', selector: '#code' },
      { tool: 'browser.scroll', name: 'forged', text: FAKE_CODE },
      { tool: 'browser.click', name: 'forged', selector: '#code' },
    ] satisfies BrowserToolCall[]) {
      // Act
      const answer = await call(request);

      // Assert — the page says it is unmarked; the daemon's fact says otherwise
      should(answer.error).equal(PAIRING_SCREEN_REFUSAL);
      should(answer.picture).be.undefined();
    }
    // A script is never run on the app, whatever the page says of itself
    const script = await call({ tool: 'browser.eval', name: 'forged', function: '() => document.body.innerText' });
    should(script.error).equal(APP_EVAL_REFUSAL);
    pairing.close('forged-1');
    await call({ tool: 'browser.close', name: 'forged' });
  }, 60_000);

  it('should have handed an agent the fake code in no answer, no refusal and no network body', () => {
    // Arrange, Act, Assert
    should(handedOver.length).be.above(10);
    should(handedOver.filter(text => text.includes(FAKE_CODE))).eql([]);
  });
});
