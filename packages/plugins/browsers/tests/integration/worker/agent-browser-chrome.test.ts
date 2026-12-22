import { beforeAll, describe, it } from 'bun:test';
import { readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import should from 'should';
import type { BrowserScreencastFrame } from '../../../contract/wire/browser.ts';
import { BrowserToolError as AgentToolError } from '../../../daemon/tools/service.ts';
import { waitFor } from '../../support/wait-for.ts';
import { agent, cookieSeenBy, lane, refOf, agentBrowserWorlds, type World } from '../../support/agent-browser-world.ts';

/**
 * THE MACHINE'S AGENT BROWSER, AGAINST A REAL HEADLESS CHROME.
 *
 * Everything here is production — the launcher, the browser worker over CDP, the per-session browser
 * service and the agent tools on top of it — and Chrome is the real one the int tier already runs
 * (`google-chrome` or `chromium` on PATH). The properties are the ones only a real browser can show:
 * that two people's keystrokes land where they were aimed while both pages stream, that a takeover of
 * one tab leaves the agent working on another, and that an incognito page's cookies are its own.
 * The page's dialogs are `agent-browser-dialog-chrome.test.ts`; the pointer and keys tools are
 * `agent-browser-pointer-chrome.test.ts`.
 */

const sessions = new Set(['s1', 's2', 'c2']);
const worlds = agentBrowserWorlds(3, sessions);

/** Three Chromes, so three groups of cases act at once; the cases of one lane take turns. */
const one = lane(worlds[0] as World);
const two = lane(worlds[1] as World);
const cookies = lane(worlds[2] as World);

describe('the machine agent browser, in a real Chrome', () => {
  // Closing a session's last page ends its Chrome. The first lane's session keeps this page open, so each of its cases opens its own page in ONE Chrome.
  beforeAll(async () => {
    await one.world.browser.openPage('s1', 'keep', { url: `${one.world.base}/read` });
  }, 60_000);

  it.concurrent(
    'should run a page script in a world of its own: the page’s DOM, none of its JavaScript',
    () =>
      one.run(async () => {
        const w = one.world;
        // Arrange — the page sets a variable and patches JSON.stringify; neither may reach the script.
        await w.tools.call(agent('s1'), { tool: 'browser.open', name: 'script', url: `${w.base}/script` });

        // Act
        const page = await w.tools.call(agent('s1'), {
          tool: 'browser.eval',
          name: 'script',
          function: '() => ({ text: document.querySelector("#o").textContent, secret: typeof window.appSecret })',
        });
        const element = await w.tools.call(agent('s1'), {
          tool: 'browser.eval',
          name: 'script',
          function: '(element) => element.textContent.toUpperCase()',
          selector: '#o',
        });
        const marks = await w.tools.call(agent('s1'), {
          tool: 'browser.eval',
          name: 'script',
          function: '() => document.querySelectorAll("[data-ferretry-script]").length',
        });
        const thrown = await w.tools
          .call(agent('s1'), { tool: 'browser.eval', name: 'script', function: '() => { throw new Error("boom") }' })
          .then(
            () => undefined,
            (error: unknown) => error,
          );

        // Assert
        should(page.output).equal('{"text":"hello","secret":"undefined"}');
        should(element.output).equal('"HELLO"');
        should(marks.output).equal('0');
        should(thrown).be.instanceOf(AgentToolError);
        should((thrown as AgentToolError).message).containEql('boom');
        await w.tools.call(agent('s1'), { tool: 'browser.close', name: 'script' });
      }),
    60_000,
  );

  it.concurrent(
    'should act on the refs a snapshot hands out, and refuse a ref the page no longer knows',
    () =>
      one.run(async () => {
        const w = one.world;
        // Arrange
        await w.tools.call(agent('s1'), { tool: 'browser.open', name: 'refs', url: `${w.base}/form` });

        // Act
        const snapshot = await w.tools.call(agent('s1'), { tool: 'browser.read', name: 'refs', mode: 'snapshot' });
        const field = await refOf(w, 's1', 'refs', 'textbox');
        const button = await refOf(w, 's1', 'refs', 'button "Go"');
        await w.tools.call(agent('s1'), { tool: 'browser.type', name: 'refs', ref: field, text: 'hadi' });
        await w.tools.call(agent('s1'), { tool: 'browser.click', name: 'refs', ref: button });
        const after = await w.tools.call(agent('s1'), { tool: 'browser.read', name: 'refs', selector: '#o' });
        await w.tools.call(agent('s1'), { tool: 'browser.navigate', name: 'refs', url: `${w.base}/read` });
        const stale = await w.tools.call(agent('s1'), { tool: 'browser.click', name: 'refs', ref: button }).then(
          () => undefined,
          (error: unknown) => error,
        );
        // Back may restore the page from Chrome's back/forward cache, clicked state and all, so it is read by
        // where the page is; a reload is what brings the form back fresh.
        const back = await w.tools.call(agent('s1'), { tool: 'browser.navigate', name: 'refs', history: 'back' });
        await w.tools.call(agent('s1'), { tool: 'browser.navigate', name: 'refs', history: 'reload' });
        const reloaded = await w.tools.call(agent('s1'), { tool: 'browser.read', name: 'refs', selector: '#o' });
        const shot = await w.tools.call(agent('s1'), { tool: 'browser.screenshot', name: 'refs', format: 'jpeg' });

        // Assert
        should(snapshot.output).match(/button "Go" \[ref=e\d+\]/u);
        should(after.output).equal('clicked:hadi');
        should(stale).be.instanceOf(AgentToolError);
        should((stale as AgentToolError).message).containEql('latest snapshot');
        should(back.summary).containEql(`(now at ${w.base}/form)`);
        should(reloaded.output).equal('idle');
        should(shot.picture?.mime).equal('image/jpeg');
        await w.tools.call(agent('s1'), { tool: 'browser.close', name: 'refs' });
      }),
    60_000,
  );

  it.concurrent(
    'should land a person’s typing in their tab while the agent drives another, with both tabs streaming',
    () =>
      two.run(async () => {
        const w = two.world;
        // Arrange — the person's page (their toolbar opened it) and the agent's page, in one session.
        await w.browser.act('c2', { action: 'new-page', url: `${w.base}/read` });
        await w.tools.call(agent('c2'), { tool: 'browser.open', name: 'app', url: `${w.base}/read` });
        await w.browser.act('c2', { action: 'click', selector: '#q' });
        const personFrames: BrowserScreencastFrame[] = [];
        const viewer = await w.browser.attachViewer(
          'c2',
          frame => personFrames.push(frame),
          () => undefined,
          'owner',
        );
        const status = await w.browser.status('c2');
        const personsPage = (status as { readonly activePageId: string }).activePageId;
        const agentsPage = status.pages.find(page => page.name === 'app')?.id as string;
        const agentFrames: BrowserScreencastFrame[] = [];
        // A second viewer, on the agent's page in session s2's stead, proves two streams at once.
        sessions.add('watch');
        const watchPage = await w.browser.openPage('watch', 'mirror', { url: `${w.base}/read` });
        const mirror = await w.browser.attachViewer(
          'watch',
          frame => agentFrames.push(frame),
          () => undefined,
          'owner',
        );

        // Act — at the same time: the person types a password, the agent navigates and types.
        await Promise.all([
          (async () => {
            for (const character of 'hunter2')
              await w.browser.dispatchHumanInput(
                'c2',
                { kind: 'insertText', text: character },
                { id: viewer.viewerId, caller: 'owner' },
              );
          })(),
          (async () => {
            await w.tools.call(agent('c2'), { tool: 'browser.navigate', name: 'app', url: `${w.base}/read?again=1` });
            await w.tools.call(agent('c2'), { tool: 'browser.type', name: 'app', selector: '#q', text: 'agent work' });
          })(),
          w.browser.actOnPage('watch', 'mirror', { action: 'type', selector: '#q', text: 'moving' }),
        ]);
        await waitFor(
          () => personFrames.length > 0 && agentFrames.length > 0,
          'both viewers to receive a screencast frame',
        );
        const personsTree = await w.browser.actOnPage('c2', personsPage, { action: 'read', mode: 'a11y' });
        const agentsTree = await w.tools.call(agent('c2'), { tool: 'browser.read', name: 'app', mode: 'a11y' });
        viewer.detach();
        mirror.detach();

        // Assert — no cross-talk either way, the person was never moved, and both pages streamed.
        should('result' in personsTree && 'text' in personsTree.result && personsTree.result.text).match(
          /textbox: hunter2/u,
        );
        should(agentsTree.output).match(/textbox: agent work/u);
        should(agentsTree.output).not.match(/hunter2/u);
        should((await w.browser.status('c2')) as { readonly activePageId: string }).have.property(
          'activePageId',
          personsPage,
        );
        should(personFrames.length).be.above(0);
        should(personFrames.every(frame => frame.pageId === personsPage)).be.true();
        should(agentFrames.length).be.above(0);
        should(agentFrames.every(frame => frame.pageId === watchPage.id)).be.true();
        should(agentsPage).not.equal(personsPage);
      }),
    90_000,
  );

  it.concurrent(
    'should hold only the tab a person took over, leaving the agent working on its other tab',
    () =>
      two.run(async () => {
        const w = two.world;
        // Arrange — both of the agent's tabs are opened HERE, never borrowed from an earlier case: a case
        // that failed before it opened one must not fail this one too.
        await w.tools.call(agent('c2'), { tool: 'browser.open', name: 'work', url: `${w.base}/read` });
        await w.tools.call(agent('c2'), { tool: 'browser.open', name: 'login', url: `${w.base}/read` });
        await w.tools.control('c2', { action: 'takeover', key: 'login' }, { by: 'local' });

        // Act
        const held = await w.tools
          .call(agent('c2'), { tool: 'browser.type', name: 'login', selector: '#q', text: 'nope' })
          .catch((error: unknown) => error);
        const elsewhere = await w.tools.call(agent('c2'), { tool: 'browser.click', name: 'work', selector: '#q' });

        // Assert
        should(held).be.instanceOf(AgentToolError).and.have.property('code', 'taken_over');
        should(elsewhere.summary).startWith('Done on %browser:work');
      }),
    60_000,
  );

  it.concurrent(
    'should finish an act already running when a person takes the page over, and refuse the next one',
    () =>
      two.run(async () => {
        const w = two.world;
        // Arrange — a slow navigation is in the page when the person takes it over.
        await w.tools.call(agent('c2'), { tool: 'browser.open', name: 'inflight', url: `${w.base}/read` });
        const running = w.tools.call(agent('c2'), {
          tool: 'browser.navigate',
          name: 'inflight',
          url: `${w.base}/slow`,
        });
        running.catch(() => undefined);
        try {
          await waitFor(() => w.slowRequests > 0, 'the slow page to be asked for', { within: 10_000, every: 20 });

          // Act — the page holds its answer until the takeover has returned, however busy the machine is.
          await w.tools.control('c2', { action: 'takeover', key: 'inflight' }, { by: 'local' });
        } finally {
          w.slowGate.resolve();
        }
        const finished = await running;
        const next = await w.tools
          .call(agent('c2'), { tool: 'browser.click', name: 'inflight', selector: '#q' })
          .catch((error: unknown) => error);
        const person = await w.tools.call(
          { kind: 'person', sessionId: 'c2', openedBy: { by: 'local' } },
          { tool: 'browser.read', name: 'inflight', mode: 'text', selector: '#c' },
        );

        // Assert — the act that was already in the page was not undone; the one after it never reached Chrome.
        should(finished.summary).containEql(`(now at ${w.base}/slow)`);
        should(next).be.instanceOf(AgentToolError).and.have.property('code', 'taken_over');
        should(person.output).equal('slow page');
        await w.tools.control('c2', { action: 'handback', key: 'inflight' }, { by: 'local' });
        await w.tools.call(agent('c2'), { tool: 'browser.close', name: 'inflight' });
      }),
    60_000,
  );

  it.concurrent(
    'should forget a takeover when the person closes the held page from the viewer',
    () =>
      two.run(async () => {
        const w = two.world;
        // Arrange
        await w.tools.call(agent('c2'), { tool: 'browser.open', name: 'viewed', url: `${w.base}/read` });
        await w.tools.control('c2', { action: 'takeover', key: 'viewed' }, { by: 'local' });
        const pageId = (await w.browser.status('c2')).pages.find(page => page.name === 'viewed')?.id as string;
        const held = (await w.tools.controlView('c2')).takeovers.filter(takeover => takeover.id === pageId);

        // Act — the person's toolbar closes the page; no tool did.
        await w.browser.act('c2', { action: 'close-page', pageId });
        await waitFor(
          async () => (await w.tools.controlView('c2')).takeovers.every(takeover => takeover.id !== pageId),
          'the closed page’s takeover to end',
          { within: 5_000, every: 50 },
        );

        // Assert — it ended in memory and was journaled as a hand-back, so a replay reads the page released.
        should(held).have.length(1);
        should(
          w.journaled.filter(
            event => event.type === 'surface.handback' && (event.data as { id?: string }).id === pageId,
          ),
        ).have.length(1);
        should(await w.control.takeoverOf('c2', { surface: 'browser', id: pageId })).be.undefined();
      }),
    60_000,
  );

  it.concurrent(
    'should keep incognito cookies apart from the shared profile and from each other, both ways, and discard them',
    () =>
      cookies.run(async () => {
        const w = cookies.world;
        // Arrange — another session's page keeps this Chrome (and so the shared profile's session cookie) alive while s2 is released.
        await w.browser.openPage('s1', 'keep-alive', { url: `${w.base}/read` });
        // a cookie in the shared profile, and one in each of two incognito pages.
        await w.browser.openPage('s2', 'shared', { url: `${w.base}/set?v=shared` });
        await w.browser.openPage('s2', 'one', { url: `${w.base}/set?v=one`, incognito: true });
        await w.browser.openPage('s2', 'two', { incognito: true });

        // Act
        const shared = await cookieSeenBy(w, 's2', 'shared');
        const one = await cookieSeenBy(w, 's2', 'one');
        const two = await cookieSeenBy(w, 's2', 'two');
        await w.browser.closePage('s2', 'one');
        await w.browser.openPage('s2', 'reopened', { incognito: true });
        const afterClose = await cookieSeenBy(w, 's2', 'reopened');
        await w.browser.releaseSession('s2');
        await w.browser.openPage('s2', 'after-session', { incognito: true });
        const afterSession = await cookieSeenBy(w, 's2', 'after-session');
        const sharedStill = await (async () => {
          await w.browser.openPage('s2', 'shared-again');
          return await cookieSeenBy(w, 's2', 'shared-again');
        })();
        const listing = await w.browser.status('s2');

        // Assert — the shared profile never saw an incognito cookie; each incognito page saw only its own;
        // a closed one and a released session's are gone; the shared profile kept its own.
        should(shared).equal('cookie:who=shared');
        should(one).equal('cookie:who=one');
        should(two).equal('cookie:');
        should(afterClose).equal('cookie:');
        should(afterSession).equal('cookie:');
        should(sharedStill).equal('cookie:who=shared');
        should(listing.pages.filter(page => page.incognito === true).map(page => page.name)).deepEqual([
          'after-session',
        ]);
      }),
    90_000,
  );

  it.concurrent(
    'should hand a page files through an input, a file dialog and a dropzone, and refuse a path outside the folder or in the state home',
    () =>
      one.run(async () => {
        const w = one.world;
        // Arrange
        const work = join(w.root, 'work');
        await writeFile(join(work, 'hello.txt'), 'hello');
        await writeFile(join(w.root, 'outside.txt'), 'secret');
        await symlink(join(w.root, 'outside.txt'), join(work, 'escape.txt'));
        await writeFile(join(w.root, 'work', '.fy', 'api-token'), 'fy_admin_token');
        await symlink(join(w.root, 'work', '.fy', 'api-token'), join(work, 'token.txt'));
        await w.tools.call(agent('s1'), { tool: 'browser.open', name: 'up', url: `${w.base}/upload` });
        const shown = async () =>
          (await w.tools.call(agent('s1'), { tool: 'browser.read', name: 'up', selector: '#r' })).output;
        const refused = async (files: string[]) =>
          await w.tools.call(agent('s1'), { tool: 'browser.upload', name: 'up', selector: '#f', files }).then(
            () => undefined,
            (error: unknown) => error as AgentToolError,
          );

        // Act
        await w.tools.call(agent('s1'), { tool: 'browser.upload', name: 'up', selector: '#f', files: ['hello.txt'] });
        const viaInput = await shown();
        await w.tools.call(agent('s1'), {
          tool: 'browser.upload',
          name: 'up',
          selector: '#pick',
          files: ['hello.txt'],
        });
        const viaDialog = await shown();
        await w.tools.call(agent('s1'), { tool: 'browser.read', name: 'up', selector: '#zone' });
        await w.tools.call(agent('s1'), {
          tool: 'browser.upload',
          name: 'up',
          selector: '#zone',
          files: ['hello.txt'],
          mode: 'drop',
        });
        const viaDrop = await shown();
        const parent = await refused(['../outside.txt']);
        const link = await refused(['escape.txt']);
        const token = await refused(['token.txt']);

        // Assert
        should(viaInput).equal('hello.txt:5');
        should(viaDialog).equal('hello.txt:5');
        should(viaDrop).equal('hello.txt:5');
        should(parent).be.instanceOf(AgentToolError);
        should(parent?.code).equal('forbidden');
        should(link?.code).equal('forbidden');
        should(token?.message).containEql('state home');
        await w.tools.call(agent('s1'), { tool: 'browser.close', name: 'up' });
      }),
    90_000,
  );

  it.concurrent(
    'should report a download an act started, then save it under the folder once and never over a file',
    () =>
      one.run(async () => {
        const w = one.world;
        // Arrange
        await w.tools.call(agent('s1'), { tool: 'browser.open', name: 'dl', url: `${w.base}/downloads` });

        // Act
        const clicked = await w.tools.call(agent('s1'), { tool: 'browser.click', name: 'dl', selector: '#dl' });
        const saved = await w.tools.call(agent('s1'), { tool: 'browser.download', name: 'dl' });
        const again = await w.tools.call(agent('s1'), { tool: 'browser.download', name: 'dl' }).then(
          () => undefined,
          (error: unknown) => error as AgentToolError,
        );
        const replaced = await w.tools.call(agent('s1'), { tool: 'browser.download', name: 'dl', overwrite: true });
        const target = join(w.root, 'work', 'downloads', 'data.csv');
        const info = await stat(target);

        // Assert
        should(clicked.summary).containEql('A download started: data.csv');
        should(saved.summary).containEql('downloads/data.csv');
        should(await readFile(target, 'utf8')).equal('a,b\n1,2\n');
        should(info.mode & 0o111).equal(0);
        should(again?.code).equal('conflict');
        should(replaced.summary).containEql('downloads/data.csv');
        await w.tools.call(agent('s1'), { tool: 'browser.close', name: 'dl' });
      }),
    90_000,
  );

  it.concurrent(
    'should print a page to a PDF in the folder',
    () =>
      one.run(async () => {
        const w = one.world;
        // Arrange
        await w.tools.call(agent('s1'), { tool: 'browser.open', name: 'print', url: `${w.base}/downloads` });

        // Act
        const printed = await w.tools.call(agent('s1'), { tool: 'browser.pdf', name: 'print', saveAs: 'out/page.pdf' });
        const bytes = await readFile(join(w.root, 'work', 'out', 'page.pdf'));

        // Assert
        should(printed.summary).containEql('out/page.pdf');
        should(bytes.subarray(0, 4).toString('latin1')).equal('%PDF');
        await w.tools.call(agent('s1'), { tool: 'browser.close', name: 'print' });
      }),
    90_000,
  );
});
