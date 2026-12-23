import { describe, it } from 'bun:test';
import { APP_EVAL_REFUSAL, PAIRING_SCREEN_REFUSAL } from '@ferretry/std/pairing-screen';
import should from 'should';
import {
  base,
  browser,
  closeStrays,
  FAKE_CODE,
  holdsCode,
  MINUTE,
  pairingScreenWorld,
} from '../../support/pairing-screen-world.ts';

/**
 * A PAGE SHOWING A LIVE PAIRING CODE, IN A REAL HEADLESS CHROME (docs/pairing.md, "Never show it to an agent"), PART TWO:
 * a plain page, a popup, the mint, a page that leaves, the script refusal and the pairing link's document. Part one is
 * `agent-browser-pairing-screen.test.ts`; the world both stand on is `support/pairing-screen-world.ts`.
 */
const { call, handedOver, open, pairing, pictures } = pairingScreenWorld();

describe('the agent browser, in a real Chrome, on a page showing a live pairing code', () => {
  it('should read the same app normally once the marker is gone', async () => {
    // Arrange, Act
    await open('plain', `${base}/plain`);
    const read = await call({ tool: 'browser.read', name: 'plain' });
    const shot = await call({ tool: 'browser.screenshot', name: 'plain' });
    const waited = await call({ tool: 'browser.wait_for', name: 'plain', text: 'hello' });
    await call({ tool: 'browser.close', name: 'plain' });

    // Assert
    should(read.text).containEql('hello');
    should(shot.picture).not.be.undefined();
    should(waited.error).be.undefined();
  }, 60_000);

  it('P1-4: should refuse a page that holds a window showing the code, a script in it, and the window too', async () => {
    // Arrange — the page's own button opens a same-origin popup (the pair screen) and keeps the handle
    await open('opener', `${base}/opener`);

    // Act — the popup opens during the click (the click's own answer may or may not be caught by the window count: the
    // group is what the later calls are held to)
    await call({ tool: 'browser.click', name: 'opener', selector: '#open' });
    await call({ tool: 'browser.wait_for', name: 'opener', time: 500 });
    // Act — afterwards, a script that would read through the handle (a script never runs on the app), and a read
    const through = await call({
      tool: 'browser.eval',
      name: 'opener',
      function: '() => window.open("", "pairwin").document.body.innerText',
    });
    const text = await call({ tool: 'browser.read', name: 'opener' });

    // Assert
    should(through.error).equal(PAIRING_SCREEN_REFUSAL);
    should(text.error).equal(PAIRING_SCREEN_REFUSAL);
    await closeStrays();
    await call({ tool: 'browser.close', name: 'opener' });
  }, 60_000);

  it('should never show the body of the pairing mint in a network log, marked page or not', async () => {
    // Arrange — a page that has called the mint route and shows no code (the panel was closed)
    await open('minted', `${base}/minted`);
    await call({ tool: 'browser.wait_for', name: 'minted', time: 500 });

    // Act
    const listed = await call({ tool: 'browser.network', name: 'minted', action: 'list' });
    const id = /^(r\d+)\b.*\/v1\/pair\/code/mu.exec(listed.text ?? '')?.[1];
    const got = await call({ tool: 'browser.network', name: 'minted', action: 'get', id: id ?? 'r1' });

    // Assert
    should(id).be.a.String();
    should(got.text).containEql('(body not shown: a pairing code)');
    await call({ tool: 'browser.close', name: 'minted' });
  }, 60_000);

  it('P1-1: should discard a read when the page that held the code navigated away during it', async () => {
    // Arrange — nothing is live when the wait starts; the daemon mints a code 200 ms into it, and the page leaves at 600 ms
    await open('leaves', `${base}/leaves`);
    setTimeout(() => pairing.open('leaves-1', Date.now() + 2 * MINUTE), 200);

    // Act — a wait on text is a read of the page; the document the code was minted over is gone by the time it ends
    const waited = await call({ tool: 'browser.wait_for', name: 'leaves', text: 'hello', timeoutMs: 5_000 });
    const afterwards = await call({ tool: 'browser.read', name: 'leaves' });

    // Assert — a navigation is no reason to forget the interval: the call overlapped it
    should(waited.error).equal(PAIRING_SCREEN_REFUSAL);
    should(afterwards.error).equal(PAIRING_SCREEN_REFUSAL);
    pairing.close('leaves-1');
    await call({ tool: 'browser.close', name: 'leaves' });
  }, 60_000);

  it('P1-2: should refuse a script on the app once a code was live, and still let a read answer', async () => {
    // Arrange — a plain app page is open; a code is minted and spent while it stays open
    await open('life', `${base}/plain`);
    pairing.open('life-1', Date.now() + 2 * MINUTE);
    pairing.close('life-1');

    // Act
    const script = await call({ tool: 'browser.eval', name: 'life', function: '() => document.body.innerText' });
    const read = await call({ tool: 'browser.read', name: 'life' });

    // Assert
    should(script.error).equal(APP_EVAL_REFUSAL);
    should(read.text).containEql('hello');
    await call({ tool: 'browser.close', name: 'life' });
  }, 60_000);

  it('P1-2: should refuse a script on an app page even when no code has been live since it loaded (and run none)', async () => {
    // Arrange — the page loads after the last code was over
    await new Promise(resolve => setTimeout(resolve, 20));
    await open('fresh', `${base}/plain`);

    // Act
    const script = await call({ tool: 'browser.eval', name: 'fresh', function: '() => document.body.innerText' });

    // Assert
    should(script.error).equal(APP_EVAL_REFUSAL);
    should(script.text).be.undefined();
    await call({ tool: 'browser.close', name: 'fresh' });
  }, 60_000);

  it('V-B20 should refuse the document a pairing link opened, and read the app’s own page a real navigation brought in once the pairing was over', async () => {
    // Arrange — a link's document on the app's origin, opened while the daemon's ledger says the code is live
    pairing.open('vb20-1', Date.now() + 2 * MINUTE);
    await open('paired', `${base}/plain#v1;code=FAKE-LINK-0001`);

    // Act — the code is redeemed; the link's document is still what the target shows
    pairing.close('vb20-1');
    await new Promise(resolve => setTimeout(resolve, 30));
    const onLink = await call({ tool: 'browser.read', name: 'paired' });
    // the app moves on to the machine's page with a real document load, after the code's interval ended
    await call({ tool: 'browser.navigate', name: 'paired', url: `${base}/d/m1` });
    await new Promise(resolve => setTimeout(resolve, 30));
    const onHome = await call({ tool: 'browser.read', name: 'paired' });

    // Assert
    should(onLink.error).equal(PAIRING_SCREEN_REFUSAL);
    should(onHome.error).be.undefined();
    await call({ tool: 'browser.close', name: 'paired' });
  }, 60_000);

  it('V-B20 should still refuse the app’s own page when a code was live after its document began', async () => {
    // Arrange — the target was tainted by a link, then a new document began, and only then a code came and went
    await open('again', `${base}/plain#v1;code=FAKE-LINK-0001`);
    await call({ tool: 'browser.navigate', name: 'again', url: `${base}/d/m1` });
    await new Promise(resolve => setTimeout(resolve, 30));
    pairing.open('vb20-2', Date.now() + 2 * MINUTE);
    await new Promise(resolve => setTimeout(resolve, 30));
    pairing.close('vb20-2');
    await new Promise(resolve => setTimeout(resolve, 30));

    // Act
    const read = await call({ tool: 'browser.read', name: 'again' });

    // Assert
    should(read.error).equal(PAIRING_SCREEN_REFUSAL);
    await call({ tool: 'browser.close', name: 'again' });
  }, 60_000);

  it('V-B20 refuses console and network records written by the pairing document after the post-pair document loads', async () => {
    pairing.open('vb20-history', Date.now() + 2 * MINUTE);
    await open('history', `${base}/history-pair#v1;code=FAKE-LINK-0001`);
    await call({ tool: 'browser.wait_for', name: 'history', time: 500 });
    pairing.close('vb20-history');
    await new Promise(resolve => setTimeout(resolve, 30));
    await call({ tool: 'browser.navigate', name: 'history', url: `${base}/d/m1` });
    await new Promise(resolve => setTimeout(resolve, 30));
    // The new document can be read. The worker's logs still cover the pairing document's lifetime.
    should((await call({ tool: 'browser.read', name: 'history' })).error).be.undefined();
    // Inspect the synthetic records through the person's unguarded service: prove they survived, without handing them
    // to the agent tool boundary. No live credential is minted anywhere in this fixture.
    const recordedConsole = await browser.lifecycleOnPage('s1', 'history', { op: 'console' });
    should(recordedConsole.reply.text).containEql(FAKE_CODE);
    const recordedNetwork = await browser.lifecycleOnPage('s1', 'history', {
      op: 'network',
      action: 'list',
      filter: '/history-record',
    });
    const id = /^(r\d+)\b/mu.exec(recordedNetwork.reply.text)?.[1];
    should(id).be.a.String();
    const recordedBody = await browser.lifecycleOnPage('s1', 'history', {
      op: 'network',
      action: 'get',
      id: id ?? 'r2',
    });
    should(recordedBody.reply.text).containEql(FAKE_CODE);
    const consoleRead = await call({ tool: 'browser.console', name: 'history' });
    const networkList = await call({ tool: 'browser.network', name: 'history', action: 'list' });
    const networkBody = await call({ tool: 'browser.network', name: 'history', action: 'get', id: id ?? 'r2' });
    await call({ tool: 'browser.close', name: 'history' });
    should(consoleRead.error).equal(PAIRING_SCREEN_REFUSAL);
    should(networkList.error).equal(PAIRING_SCREEN_REFUSAL);
    should(networkBody.error).equal(PAIRING_SCREEN_REFUSAL);
  }, 60_000);

  it('should have handed an agent the fake code in no answer, no refusal and no network body', () => {
    // Arrange, Act, Assert
    should(handedOver.length).be.above(10);
    should(handedOver.filter(text => text.includes(FAKE_CODE))).eql([]);
  });

  it('should have handed an agent the fake code in no picture or pdf, as far as bytes can say (pixels and glyph ids cannot be read back as words)', () => {
    // Arrange, Act, Assert — holdsCode looks for the literal code, as UTF-16 and inside the Flate streams of a pdf; a picture
    // of a marked page was REFUSED above, and that refusal, not this look, is what keeps the pixels from an agent.
    should(pictures.length).be.above(0);
    should(pictures.filter(bytes => holdsCode(bytes, FAKE_CODE)).length).equal(0);
  });
});
