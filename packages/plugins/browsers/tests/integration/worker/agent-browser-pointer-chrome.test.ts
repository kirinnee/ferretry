import { describe, it } from 'bun:test';
import should from 'should';
import { BrowserTools as AgentToolService } from '../../../daemon/tools/service.ts';
import { waitFor } from '../../support/wait-for.ts';
import { agent, lane, useAgentBrowserWorlds, type World } from '../../support/agent-browser-world.ts';

/**
 * THE POINTER AND KEYS TOOLS, IN A REAL CHROME.
 *
 * Each case opens its own page in an incognito context of its own, so the cases run side by side in the one Chrome:
 * a context's pages are inspected for sensitive fields together, and a case that opened or closed a page beside
 * another's would fail the other's inspection by design.
 */

const worlds = useAgentBrowserWorlds(3, new Set(['s1']));

/** Three Chromes, so three cases act at once; the cases of one lane take turns. */
const a = lane(worlds[0] as World);
const b = lane(worlds[1] as World);
const c = lane(worlds[2] as World);

describe('the pointer and keys tools, in a real Chrome', () => {
  /** The pointer page's helpers, acting as the agent of one lane's session. */
  function pointer(w: World) {
    /** Open the pointer page, run the act, and answer what the page logged. */
    async function onPointerPage(name: string, act: () => Promise<unknown>): Promise<string> {
      await w.tools.call(agent('s1'), { tool: 'browser.open', name, url: `${w.base}/pointer` });
      try {
        await act();
        return (await w.tools.call(agent('s1'), { tool: 'browser.read', name, selector: '#log' })).output ?? '';
      } finally {
        await w.tools.call(agent('s1'), { tool: 'browser.close', name });
      }
    }
    const call = (request: Parameters<AgentToolService['call']>[1]) => w.tools.call(agent('s1'), request);
    return { onPointerPage, call };
  }

  it.concurrent(
    'should hover an element and a point',
    () =>
      a.run(async () => {
        const w = a.world;
        const { onPointerPage, call } = pointer(w);
        const logged = await onPointerPage('hover', async () => {
          await call({ tool: 'browser.hover', name: 'hover', selector: '#hov' });
        });
        should(logged).containEql('hover;');
      }),
    60_000,
  );

  it.concurrent(
    'should drag element to element, and point to point with the mouse',
    () =>
      b.run(async () => {
        const w = b.world;
        const { onPointerPage, call } = pointer(w);
        const dropped = await onPointerPage('drag-el', async () => {
          await call({ tool: 'browser.drag', name: 'drag-el', fromSelector: '#src', toSelector: '#dst' });
        });
        const dragged = await onPointerPage('drag-pt', async () => {
          await call({ tool: 'browser.drag', name: 'drag-pt', fromX: 40, fromY: 160, toX: 380, toY: 160, steps: 12 });
        });
        should(dropped).containEql('dropped;');
        should(dragged).containEql('down;up:moved;');
      }),
    60_000,
  );

  it.concurrent(
    'should move, press, release and wheel the mouse',
    () =>
      b.run(async () => {
        const w = b.world;
        const { onPointerPage, call } = pointer(w);
        const logged = await onPointerPage('mouse', async () => {
          await call({ tool: 'browser.mouse', name: 'mouse', action: 'move', x: 100, y: 160 });
          await call({ tool: 'browser.mouse', name: 'mouse', action: 'down' });
          await call({ tool: 'browser.mouse', name: 'mouse', action: 'up' });
          await call({ tool: 'browser.mouse', name: 'mouse', action: 'wheel', deltaY: 200 });
        });
        should(logged).containEql('down;up:still;');
        should(logged).containEql('wheel:1;');
      }),
    60_000,
  );

  it.concurrent(
    'should press chords on a focused element',
    () =>
      b.run(async () => {
        const w = b.world;
        const { onPointerPage, call } = pointer(w);
        const logged = await onPointerPage('press', async () => {
          await call({
            tool: 'browser.press',
            name: 'press',
            selector: '#k',
            keys: ['Enter', 'Control+a', 'ArrowDown'],
          });
        });
        should(logged).equal('key:Enter;key:a+ctrl;key:ArrowDown;');
      }),
    60_000,
  );

  it.concurrent(
    'should scroll to an element, to a text, by a distance and by screens',
    () =>
      a.run(async () => {
        const w = a.world;
        const { onPointerPage, call } = pointer(w);
        // A page hears its own scroll on a later frame — a wheel scroll lands later still — so the log is
        // watched until the page reports it, not read once straight after the act.
        const scrolled = async (name: string): Promise<void> =>
          await waitFor(
            async () =>
              ((await call({ tool: 'browser.read', name, selector: '#log' })).output ?? '').includes('scrolled;'),
            `${name} to report its scroll`,
            { within: 10_000, every: 50 },
          );
        const toElement = await onPointerPage('scroll-el', async () => {
          await call({ tool: 'browser.scroll', name: 'scroll-el', selector: '#end' });
          await scrolled('scroll-el');
        });
        const toText = await onPointerPage('scroll-text', async () => {
          await call({ tool: 'browser.scroll', name: 'scroll-text', text: 'The end of the page' });
          await scrolled('scroll-text');
        });
        const byDistance = await onPointerPage('scroll-by', async () => {
          await call({ tool: 'browser.scroll', name: 'scroll-by', deltaY: 600 });
          await scrolled('scroll-by');
        });
        const byPages = await onPointerPage('scroll-pages', async () => {
          await call({ tool: 'browser.scroll', name: 'scroll-pages', pages: 1 });
          await scrolled('scroll-pages');
        });
        for (const logged of [toElement, toText, byDistance, byPages]) should(logged).containEql('scrolled;');
      }),
    60_000,
  );

  it.concurrent(
    'should select an option by value and by label',
    () =>
      c.run(async () => {
        const w = c.world;
        const { onPointerPage, call } = pointer(w);
        const byValue = await onPointerPage('select-value', async () => {
          await call({ tool: 'browser.select', name: 'select-value', selector: '#s', values: ['uk'] });
        });
        const byLabel = await onPointerPage('select-label', async () => {
          await call({ tool: 'browser.select', name: 'select-label', selector: '#s', values: ['United States'] });
        });
        should(byValue).equal('picked:uk;');
        should(byLabel).equal('picked:us;');
      }),
    60_000,
  );

  it.concurrent(
    'should tick a box and untick it',
    () =>
      a.run(async () => {
        const w = a.world;
        const { onPointerPage, call } = pointer(w);
        const logged = await onPointerPage('check', async () => {
          await call({ tool: 'browser.check', name: 'check', selector: '#cb', checked: true });
          await call({ tool: 'browser.check', name: 'check', selector: '#cb', checked: false });
        });
        should(logged).equal('checked:true;checked:false;');
      }),
    60_000,
  );

  it.concurrent(
    'should fill a form, and answer a password field with the same strict Done as any other (lead decision 4)',
    () =>
      c.run(async () => {
        const w = c.world;
        const { onPointerPage, call } = pointer(w);
        let plain = '';
        let secret = '';
        const logged = await onPointerPage('form', async () => {
          plain = (
            await call({
              tool: 'browser.fill_form',
              name: 'form',
              fields: [
                { selector: '#fn', text: 'hadi' },
                { selector: '#cb', checked: true },
                { selector: '#s', option: 'uk' },
              ],
            })
          ).summary;
          secret = (
            await call({
              tool: 'browser.fill_form',
              name: 'form',
              fields: [{ selector: '#pw', text: 'not-a-real-secret' }],
            })
          ).summary;
        });
        should(logged).containEql('checked:true;');
        should(logged).containEql('picked:uk;');
        // A fill answers "Done on %browser:…" and nothing about the field it hit; the password flag stays inside, for
        // who the page signs in (unit: I154).
        should(plain).startWith('Done on %browser:form');
        should(secret).startWith('Done on %browser:form');
        should(plain).not.containEql('password');
        should(secret).not.containEql('password');
        should(secret).not.containEql('browser_ask_owner');
      }),
    60_000,
  );

  it.concurrent(
    'should answer a type into a password field with the same strict Done as any other (lead decision 4)',
    () =>
      c.run(async () => {
        const w = c.world;
        const { onPointerPage, call } = pointer(w);
        await w.tools.call(agent('s1'), { tool: 'browser.open', name: 'typed', url: `${w.base}/pointer` });
        const secret = await call({ tool: 'browser.type', name: 'typed', selector: '#pw', text: 'not-a-real-secret' });
        const plain = await call({ tool: 'browser.type', name: 'typed', selector: '#fn', text: 'hadi' });
        await w.tools.call(agent('s1'), { tool: 'browser.close', name: 'typed' });
        should(secret.summary).startWith('Done on %browser:typed');
        should(plain.summary).startWith('Done on %browser:typed');
        should(secret.summary).not.containEql('password');
        should(plain.summary).not.containEql('password');
      }),
    60_000,
  );

  it.concurrent(
    'should outline an element and clear the outline',
    () =>
      b.run(async () => {
        const w = b.world;
        const { onPointerPage, call } = pointer(w);
        await w.tools.call(agent('s1'), { tool: 'browser.open', name: 'light', url: `${w.base}/pointer` });
        const lit = await call({ tool: 'browser.highlight', name: 'light', selector: '#hov' });
        const cleared = await call({ tool: 'browser.highlight', name: 'light', clear: true });
        await w.tools.call(agent('s1'), { tool: 'browser.close', name: 'light' });
        should(lit.summary).startWith('Done on %browser:light');
        should(cleared.summary).startWith('Done on %browser:light');
      }),
    60_000,
  );
});
