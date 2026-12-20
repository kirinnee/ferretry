import { afterEach, describe, expect, it } from 'bun:test';
import { interact, mount, must, RouterProvider } from '@ferretry/app/testing';
import { newFerretHandoff } from '@ferretry/core-ferrets/contract';
import { ToolsTab } from '../../../app/features/tools-tab.tsx';
import {
  AT,
  type Call,
  click,
  ferret,
  install,
  OTHER,
  PROJECT,
  project,
  recordingClient,
  settle,
  summary,
  typeInto,
} from './support.tsx';

interface Script {
  projects?: unknown;
  packages?: ReturnType<typeof summary>[];
  installs?: ReturnType<typeof install>[];
  needs?: unknown[];
  ferrets?: unknown[];
  send?: (call: Call) => unknown;
  search?: unknown;
  read?: () => unknown;
}

const tab = async (script: Script = {}, daemon: string | null = 'here') => {
  const recorded = recordingClient(call => {
    const failed = script.read?.();
    if (failed !== undefined && call.route.startsWith('GET /v1/tools') && call.route !== 'GET /v1/tools/search')
      return failed;
    if (call.route === 'GET /v1/projects')
      return script.projects ?? [project(PROJECT, 'ferretry', '/w/ferretry'), project(OTHER, 'other', '/w/other')];
    if (call.route === 'GET /v1/tools')
      return {
        packages: script.packages ?? [summary('jq'), summary('yq')],
        installs: script.installs ?? [install('jq')],
      };
    if (call.route === 'GET /v1/tools/needs') return { needs: script.needs ?? [] };
    if (call.route === 'GET /v1/ferrets') return script.ferrets ?? [ferret('mira', '/w/ferretry')];
    if (call.route === 'POST /v1/ferrets/:ferretId/send') return script.send?.(call) ?? {};
    if (call.route === 'GET /v1/tools/search') return script.search;
    return new Error(`no route ${call.route}`);
  });
  const view = await mount(
    <RouterProvider>
      <ToolsTab client={recorded.client} daemon={daemon ?? undefined} />
    </RouterProvider>,
  );
  await settle();
  const row = (title: string) => view.container.querySelector(`[data-tool-row="${title}"]`);
  const button = (words: string) =>
    [...view.container.querySelectorAll('button, a')].find(found => found.textContent === words);
  const text = () => view.container.textContent ?? '';
  /** The page reads again when it comes back to the screen. */
  const reread = async () => {
    for (const state of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      await interact(() => void document.dispatchEvent(new Event('visibilitychange')));
      await settle();
    }
  };
  return { ...recorded, view, row, button, text, reread };
};

const sends = (calls: readonly Call[]) => calls.filter(call => call.route === 'POST /v1/ferrets/:ferretId/send');

afterEach(() => {
  newFerretHandoff.clear();
});

describe('Settings › Project tools', () => {
  it('shows the project’s tools and what this machine could add, reading quietly', async () => {
    const page = await tab();
    expect(page.row('jq')?.textContent).toContain('Ready');
    expect(page.row('jq')?.textContent).toContain('what jq does');
    expect(page.row('yq')?.textContent).toContain('Ask mira to add yq');
    expect(page.calls.every(call => call.quiet === true)).toBe(true);
    await page.view.unmount();
  });

  it('asks the chosen ferret at once, then links to its chat', async () => {
    let release: (value: object) => void = () => undefined;
    const page = await tab({ send: () => new Promise(resolve => (release = resolve)) });
    await click(page.button('Ask mira to add yq'), 'the ask button');
    // Shown before the daemon answered.
    expect(page.text()).toContain('Sending…');
    expect(page.button('Ask mira to add yq')).toBeUndefined();
    release({});
    await settle();
    expect(page.text()).toContain('mira has your message');
    expect((page.button('Open chat') as HTMLAnchorElement).getAttribute('href')).toBe('/d/here/ferrets/mira/chat');
    const [sent] = sends(page.calls);
    expect(sent?.params).toEqual({ ferretId: 'mira' });
    const body = sent?.body as { message: string; sendId: string };
    expect(body.message).toContain('fy tool need yq');
    expect(body.message).not.toContain('what yq does');
    expect(sent?.headers).toEqual({ 'x-fy-request-id': body.sendId });
    await page.view.unmount();
  });

  it('keeps a message that did not go, and sends the same one again', async () => {
    let tries = 0;
    const page = await tab({
      send: () => {
        tries += 1;
        return tries === 1 ? new Error('the ferret is gone') : {};
      },
    });
    await click(page.button('Ask mira to add yq'), 'the ask button');
    expect(page.text()).toContain('Not sent');
    expect(page.text()).toContain('the ferret is gone');
    await click(page.button('Try again'), 'try again');
    expect(page.text()).toContain('mira has your message');
    const ids = sends(page.calls).map(call => (call.body as { sendId: string }).sendId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1] as string);
    await page.view.unmount();
  });

  it('shows an open request with a link to the ask, and offers no second ask for it', async () => {
    const page = await tab({
      needs: [
        { ask: 'A7', tool: 'yq', project: { id: PROJECT, name: 'ferretry' }, ferret: 'mira', at: AT },
        { ask: 'A8', tool: 'gone', project: { id: PROJECT, name: 'ferretry' }, at: AT },
      ],
    });
    expect((page.button('Open request') as HTMLAnchorElement).getAttribute('href')).toBe(
      '/d/here/ferrets/mira/chat?ask=A7',
    );
    expect(page.text()).toContain('mira asked for it.');
    expect(page.text()).toContain('A ferret asked for it.');
    expect(page.button('Ask mira to add yq')).toBeUndefined();
    await page.view.unmount();
  });

  it('forgets “Asked” once the request is seen, so it does not come back after the answer and can be asked again', async () => {
    const script: Script = {};
    const page = await tab(script);
    await click(page.button('Ask mira to add yq'), 'ask');
    expect(page.row('yq')?.textContent).toContain('Asked');
    // The ferret's real request arrives.
    script.needs = [{ ask: 'A7', tool: 'yq', project: { id: PROJECT, name: 'ferretry' }, ferret: 'mira', at: AT }];
    await page.reread();
    expect(page.text()).toContain('Waiting for you');
    expect(page.text()).not.toContain('mira has your message');
    // Declined: the request goes, and nothing of the old send returns.
    script.needs = [];
    await page.reread();
    expect(page.text()).not.toContain('mira has your message');
    expect(page.button('Ask mira to add yq')).toBeDefined();
    await page.view.unmount();
  });

  it('lets a sent message be dismissed', async () => {
    const page = await tab();
    await click(page.button('Ask mira to add yq'), 'ask');
    await click(page.button('Dismiss'), 'dismiss');
    expect(page.button('Ask mira to add yq')).toBeDefined();
    expect(page.text()).not.toContain('mira has your message');
    await page.view.unmount();
  });

  it('says “Not sent” in both places, with a way to retry, choose another ferret or let it go', async () => {
    const page = await tab({
      send: () => new Error('the ferret is gone'),
      ferrets: [ferret('mira', '/w/ferretry'), ferret('sol', '/w/ferretry', '2026-12-19T00:00:00.000Z')],
    });
    await click(page.button('Ask mira to add yq'), 'ask');
    const places = () => [...page.view.container.querySelectorAll('[data-tools-failed]')];
    expect(places()).toHaveLength(2);
    for (const place of places())
      expect([...place.querySelectorAll('button')].map(button => button.textContent)).toEqual([
        'Try again',
        'Choose another ferret',
        'Dismiss',
      ]);
    expect(page.row('yq')?.textContent).toContain('Not sent');
    expect(page.row('yq')?.textContent).not.toContain('Asked');
    await click(page.button('Choose another ferret'), 'choose another');
    expect(places()).toHaveLength(0);
    expect(document.activeElement?.textContent).toContain('mira');
    await click(page.button('Ask mira to add yq'), 'ask again');
    await click(page.button('Dismiss'), 'dismiss');
    expect(places()).toHaveLength(0);
    await page.view.unmount();
  });

  it('with one ferret, a send that failed offers a new ferret with the request filled in', async () => {
    const page = await tab({ send: () => new Error('the ferret is gone') });
    await click(page.button('Ask mira to add yq'), 'ask');
    const link = page.button('Start another ferret') as HTMLAnchorElement;
    await click(link, 'start another');
    expect(newFerretHandoff.peek('here')).toContain('fy tool need yq');
    await page.view.unmount();
  });

  it('with no running ferret, offers a new one with the request handed over in memory, never in the address', async () => {
    const page = await tab({ ferrets: [] });
    expect(page.text()).toContain('No ferret is running in ferretry.');
    const link = page.button('New ferret to add yq') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/d/here/new?folder=%2Fw%2Fferretry');
    await click(link, 'the new ferret link');
    expect(newFerretHandoff.peek('here')).toContain('fy tool need yq');
    expect(window.location.href).not.toContain('tool');
    await page.view.unmount();
  });

  it('searches the Nix list and offers the right ask for each result', async () => {
    const page = await tab({
      search: {
        pin: 'abc',
        total: 40,
        from: 'stored',
        results: [
          { attr: 'jq', version: '1.7', license: 'MIT', homepage: 'https://jqlang.org' },
          { attr: 'yq', description: 'yaml' },
          { attr: 'ripgrep', homepage: 'javascript:alert(1)' },
        ],
      },
    });
    await typeInto(page.view.container.querySelector('input[type="search"]'), ' q ');
    await click(page.button('Search'), 'search');
    expect(page.calls.find(call => call.route === 'GET /v1/tools/search')?.query).toEqual({ q: 'q' });
    expect(page.text()).toContain('Showing 3 of 40');
    const results = [...page.view.container.querySelectorAll('[data-setting-group="Find a tool"] [data-tool-row]')];
    expect(results.map(row => row.getAttribute('data-tool-row'))).toEqual(['jq', 'yq', 'ripgrep']);
    expect(results[0]?.textContent).toContain('In this project');
    expect(results[0]?.textContent).toContain('Licence: MIT');
    expect(results[1]?.textContent).toContain('Ask mira to add yq');
    expect(results[2]?.textContent).toContain('Ask mira to set up ripgrep');
    expect(results[2]?.textContent).toContain('Licence not listed');
    // Only an https address becomes a link.
    expect(page.view.container.innerHTML).not.toContain('javascript:alert');
    await page.view.unmount();
  });

  it('says why a search could not be answered, and when nothing was found', async () => {
    for (const [search, words] of [
      [{ unavailable: 'offline, and nothing is stored' }, 'offline, and nothing is stored'],
      [{ pin: 'a', total: 0, from: 'stored', results: [] }, 'Nothing found'],
      [{ pin: 'a', total: 1, from: 'stored', results: [{ attr: 'jql' }] }, '1 found.'],
      [new Error('the daemon did not answer'), 'the daemon did not answer'],
    ] as const) {
      const page = await tab({ search });
      await typeInto(page.view.container.querySelector('input[type="search"]'), 'x');
      await click(page.button('Search'), 'search');
      expect(page.text()).toContain(words);
      await page.view.unmount();
    }
  });

  it('asks for a project first when there is none', async () => {
    const page = await tab({ projects: [] });
    expect(page.text()).toContain('Add a project first');
    await page.view.unmount();
  });

  it('says so when a project has no tools', async () => {
    const page = await tab({ installs: [], packages: [] });
    expect(page.text()).toContain('No tools yet');
    await page.view.unmount();
  });

  it('shows the daemon’s sentence when the first read fails, and reads again on request', async () => {
    let broken = true;
    const page = await tab({ read: () => (broken ? new Error('tools are off') : undefined) });
    expect(page.text()).toContain('tools are off');
    broken = false;
    await click(page.button('Try again'), 'try again');
    expect(page.row('jq')).not.toBeNull();
    await page.view.unmount();
  });

  it('offers “Confirm it’s you” when the read wants the passkey, and then reads openly', async () => {
    let locked = true;
    const page = await tab({
      read: () =>
        locked ? Object.assign(new Error('confirm'), { status: 403, code: 'grant_step_up_required' }) : undefined,
    });
    locked = false;
    await click(page.button('Confirm it’s you to see this'), 'confirm');
    expect(page.row('jq')).not.toBeNull();
    expect(page.calls.findLast(call => call.route === 'GET /v1/tools')?.quiet).toBe(false);
    await page.view.unmount();
  });

  it('draws no links without a machine to link into', async () => {
    const page = await tab({ ferrets: [] }, null);
    expect(must(page.row('yq'), 'the yq row').querySelector('a')).toBeNull();
    await page.view.unmount();
  });
});
