import { describe, it } from 'bun:test';
import { join } from 'node:path';
import should from 'should';
import { nodeStagedFiles } from '../../../daemon/tools/adapters/staged-files.ts';
import { rootFiles } from '../../../daemon/tools/files.ts';
import { BrowserToolError as AgentToolError, BrowserTools as AgentToolService } from '../../../daemon/tools/service.ts';
import { browserKernel } from '../../support/kernel.ts';
import { wallClock } from '../../support/wall-clock.ts';
import { workRoots } from '../../support/work-root.ts';
import { waitFor } from '../../support/wait-for.ts';
import { agent, lane, refOf, useAgentBrowserWorlds, type World } from '../../support/agent-browser-world.ts';

/**
 * A PAGE'S DIALOG IN A REAL CHROME: HELD FOR THE AGENT, AND WHAT A FROZEN TAB DOES TO THE REST.
 *
 * A page with a prompt open cannot run script, so every status that inspects it for sensitive fields waits out its
 * deadline. The two cases below are the only ones that pay for that, so they stand apart from the browser's other tools
 * and run side by side, each in a world (Chrome, worker and site) of its own.
 */

const worlds = useAgentBrowserWorlds(2, new Set(['s1', 's2']));
const first = lane(worlds[0] as World);
const second = lane(worlds[1] as World);

describe('a page dialog, in a real Chrome', () => {
  it.concurrent(
    'should hold a dialog for the agent, wait on the page, log the console and requests, adopt a popup and emulate a phone',
    () =>
      first.run(async () => {
        const w = first.world;
        // Arrange
        const call = async (tool: object) => await w.tools.call(agent('s1'), tool as never);
        await call({ tool: 'browser.open', name: 'life', url: `${w.base}/lifecycle` });

        // Act
        const waited = await call({ tool: 'browser.wait_for', name: 'life', text: 'late-text', timeoutMs: 10_000 });
        const button = await refOf(w, 's1', 'life', 'button "Ask"');
        const clicked = await call({ tool: 'browser.click', name: 'life', ref: button });
        const answered = await call({ tool: 'browser.dialog', name: 'life', action: 'accept', promptText: 'hadi' });
        const after = await call({ tool: 'browser.read', name: 'life', selector: '#o' });
        const consoleLog = await call({ tool: 'browser.console', name: 'life' });
        const listed = await call({ tool: 'browser.network', name: 'life', action: 'list', filter: '/ping' });
        const id = /^(r\d+)/mu.exec(listed.output ?? '')?.[1] ?? '';
        const shown = await call({ tool: 'browser.network', name: 'life', action: 'get', id });
        await call({ tool: 'browser.click', name: 'life', selector: '#pop' });
        let tabs = await call({ tool: 'browser.tabs', action: 'list' });
        await waitFor(
          async () => {
            tabs = await call({ tool: 'browser.tabs', action: 'list' });
            return (tabs.summary ?? '').includes('Popups with no name yet');
          },
          'the popup to show up in browser.tabs',
          { within: 10_000, every: 100 },
        );
        const emulated = await call({ tool: 'browser.emulate', name: 'life', viewport: { width: 390, height: 844 } });
        const reset = await call({ tool: 'browser.emulate', name: 'life', reset: true });

        // Assert
        should(waited.matched).be.true();
        should(clicked.summary).containEql('prompt dialog is waiting');
        should(answered.summary).containEql('prompt');
        should(after.output).equal('answer:hadi');
        should(consoleLog.output).containEql('logged-by-page');
        should(listed.output).containEql('/ping');
        should(shown.output).containEql('pong');
        should(shown.output?.toLowerCase()).not.containEql('x-api-key');
        should(tabs.summary).containEql('Popups with no name yet');
        should(emulated.summary).containEql('viewport 390x844');
        should(reset.summary).not.be.empty();
        await call({ tool: 'browser.close', name: 'life' });
      }),
    90_000,
  );

  it.concurrent(
    'should still list the tabs while a dialog freezes one, and still refuse to read an app tab while a code is live',
    () =>
      second.run(async () => {
        const w = second.world;
        // Arrange — an app tab, and a tab frozen by a prompt nobody answered: its fields can no longer be inspected.
        await w.tools.call(agent('s2'), { tool: 'browser.open', name: 'app-tab', url: `${w.base}/form` });
        await w.tools.call(agent('s2'), { tool: 'browser.open', name: 'frozen', url: `${w.base}/lifecycle` });
        const opened = await w.tools.call(agent('s2'), { tool: 'browser.click', name: 'frozen', selector: '#ask' });
        // The same browser, seen while a pairing code is live and this site is the app's.
        const live = new AgentToolService({
          browser: w.browser,
          control: w.control,
          kernel: browserKernel().kernel,
          policy: { allows: async () => true },
          files: rootFiles(
            workRoots(join(w.root, 'work'), join(w.root, 'work', '.fy')),
            nodeStagedFiles(join(w.root, 'upload'), wallClock()),
          ),
          binaryName: 'fy',
          protection: {
            now: () => Date.now(),
            appOrigins: () => new Set([new URL(w.base).origin]),
            liveSince: () => true,
          },
        });
        const refusal = async (name: string) =>
          await live.call(agent('s2'), { tool: 'browser.read', name, selector: '#o' }).then(
            () => undefined,
            (error: unknown) => error as AgentToolError,
          );

        // Act
        const tabs = await live.call(agent('s2'), { tool: 'browser.tabs', action: 'list' });
        const app = await refusal('app-tab');
        const frozen = await refusal('frozen');

        // Assert — only the list stops failing: a tab it lists as withheld is no safer to read.
        should(opened.summary).containEql('prompt dialog is waiting');
        should(tabs.summary).containEql('%browser:frozen');
        should(app).be.instanceOf(AgentToolError);
        should(app?.code).equal('forbidden');
        should(app?.message).containEql('pairing code');
        should(frozen).be.instanceOf(AgentToolError);
        should(frozen?.code).equal('forbidden');
        // The worker dismisses a dialog nobody answers after its hold (30 s); this run may have outlasted it.
        await w.tools
          .call(agent('s2'), { tool: 'browser.dialog', name: 'frozen', action: 'dismiss' })
          .catch(() => undefined);
        await w.tools.call(agent('s2'), { tool: 'browser.close', name: 'frozen' });
        await w.tools.call(agent('s2'), { tool: 'browser.close', name: 'app-tab' });
      }),
    90_000,
  );
});
