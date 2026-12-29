import { beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import type { FindPageProps } from '../../../../app/features/find/find-page.tsx';
import { CANNOT_REVIEW } from '../../../../app/features/find/find-model.ts';
import type { Opening } from '../../../../app/features/find/find-open.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { click, settle, typeInto } from '../support/dom-form.ts';
import { findClient, item, itemId, list, page } from '../support/find-fake.ts';
import { type AddressChange, AddressedFind } from '../support/find-addressed.tsx';
import { fakeClient } from '../support/registry-client.ts';
import { installPreview } from '../support/registry-views.ts';
import type { FindFilter } from '../../../../app/features/find/find-model.ts';

beforeEach(() => {
  document.body.replaceChildren();
});

const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const text = (): string => document.body.textContent ?? '';
const members = {
  list: async () => [],
  browse: async () => ({ kind: 'refused' as const }),
  openItem: async () => ({ kind: 'refused' as const }),
};
const machines = [{ connection: daemonConnection({ daemonId: 'alpha' }), name: 'Studio' }];
const NOW = Date.parse('2026-12-20T12:00:00Z');

async function open(
  script: Parameters<typeof findClient>[0],
  extra: Partial<Omit<FindPageProps, 'address'>> & { start?: FindFilter } = {},
  opened?: Parameters<typeof findClient>[1],
) {
  const fake = findClient(script, opened);
  const adds: string[] = [];
  const changes: AddressChange[] = [];
  const view = await mount(
    <AddressedFind
      log={changes}
      client={fake.client}
      members={members as never}
      machines={machines}
      onAddRegistry={() => adds.push('add')}
      now={() => NOW}
      debounceMs={0}
      pollMs={5}
      {...extra}
    />,
  );
  await settle();
  return { ...fake, view, adds, changes };
}

describe('the rows', () => {
  it('shows name, one line, which list, signed or not, and downloaded or update', async () => {
    const { calls } = await open(() =>
      page([
        item(1, { name: 'pdf-forms', summary: 'Fill in PDF forms', installed: true }),
        item(2, { name: 'pdf-tools', signed: false, list: { id: 'mcp', name: 'MCP Registry', type: 'public' } }),
        item(3, { name: 'old-thing', installed: true, update: true, version: '2.0.0' }),
      ]),
    );
    expect(calls).toHaveLength(1);
    const rows = all('[data-find-row]');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain('pdf-forms');
    expect(rows[0]?.textContent).toContain('Fill in PDF forms');
    expect(rows[0]?.textContent).toContain('from Mine (your registry)');
    expect(rows[0]?.textContent).toContain('Downloaded');
    expect(rows[0]?.textContent).not.toContain('Signed');
    expect(rows[2]?.textContent).not.toContain('Update available');
    expect(rows[0]?.querySelector('[data-find-download]')).toBeNull();
    expect(rows[1]?.textContent).toContain('Not signed');
    expect(rows[1]?.textContent).toContain('from MCP Registry');
    expect(rows[1]?.textContent).not.toContain('public list');
    expect(rows[2]?.querySelector('[data-find-download]')?.textContent).toContain('Update');
    expect(q('[data-find-status]')?.textContent).toBe('3 results');
  });

  it('a published plugin has its sign (initials, hidden from a screen reader) beside its name; a skill and an MCP server have none', async () => {
    await open(() =>
      page([
        item(1, { name: 'pdf-forms', kind: 'plugin' }),
        item(2, { name: 'pdf-tools', kind: 'skill' }),
        item(3, { name: 'pdf-feed', kind: 'mcp' }),
      ]),
    );
    const rows = all('[data-find-row]');
    const sign = rows[0]?.querySelector<HTMLElement>('[data-plugin-sign]');
    expect(sign?.getAttribute('data-plugin-sign'), 'no icon of ours for a published name: initials').toBe('initials');
    expect(sign?.textContent).toBe('PF');
    expect(sign?.getAttribute('aria-hidden')).toBe('true');
    expect(rows[0]?.querySelector('h2')?.textContent).toContain('pdf-forms');
    expect(rows[1]?.querySelector('[data-plugin-sign]')).toBeNull();
    expect(rows[2]?.querySelector('[data-plugin-sign]')).toBeNull();
  });

  it('shows a name or line that looks like markup as plain text, never as an element', async () => {
    await open(() => page([item(1, { name: '<img src=x onerror=alert(1)>', summary: '<script>boom()</script>' })]));
    const row = q('[data-find-row]');
    expect(row?.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(row?.textContent).toContain('<script>boom()</script>');
    expect(row?.querySelector('img, script')).toBeNull();
  });
});

describe('searching', () => {
  it('sends what is typed and what is chosen, and keeps the old rows until the new page arrives', async () => {
    let release: (answer: ReturnType<typeof page>) => void = () => {};
    const second = new Promise<ReturnType<typeof page>>(resolve => (release = resolve));
    const { calls } = await open((_call, index) => (index === 0 ? page([item(1), item(2)]) : second));
    await typeInto(q('[data-find-search]'), 'pdf');
    await settle();
    expect(calls.at(-1)?.query.get('q')).toBe('pdf');
    // The search is on its way: the first search's rows are still there, and the list says it is busy.
    expect(all('[data-find-row]')).toHaveLength(2);
    expect(q('[data-find-results]')?.getAttribute('aria-busy')).toBe('true');
    release(page([item(9, { name: 'pdf-9' })]));
    await settle();
    expect(all('[data-find-row]').map(row => row.dataset.findRow)).toEqual([itemId(9)]);
    await click(q('[data-find-chip="mcp"]'));
    await settle();
    expect(calls.at(-1)?.query.get('kind')).toBe('mcp');
    await click(q('[data-find-downloaded]'));
    await settle();
    expect(calls.at(-1)?.query.get('installed')).toBe('true');
    expect(q('[data-find-downloaded]')?.getAttribute('aria-pressed')).toBe('true');
    await click(all('[data-find-chip]').find(chip => chip.dataset.findChip === 'mine') ?? null);
    await settle();
    expect(calls.at(-1)?.query.get('list')).toBe('mine');
  });

  it('drops a page that arrives after a newer search was made', async () => {
    let releaseFirst: (answer: ReturnType<typeof page>) => void = () => {};
    const first = new Promise<ReturnType<typeof page>>(resolve => (releaseFirst = resolve));
    await open((_call, index) => (index === 0 ? first : page([item(5, { name: 'second' })])));
    await typeInto(q('[data-find-search]'), 'x');
    await settle();
    releaseFirst(page([item(4, { name: 'stale' })]));
    await settle();
    expect(text()).toContain('second');
    expect(text()).not.toContain('stale');
  });
});

describe('pages', () => {
  it('asks for the next page with the cursor it was given and adds it after the rows shown', async () => {
    const { calls } = await open((_call, index) =>
      index === 0 ? page([item(1), item(2)], { next: 'cur-1' }) : page([item(2), item(3)]),
    );
    expect(q('[data-find-status]')?.textContent).toBe('Showing the first 2');
    await click(q('[data-find-more]'));
    await settle();
    expect(calls[1]?.query.get('cursor')).toBe('cur-1');
    expect(all('[data-find-row]').map(row => row.dataset.findRow)).toEqual([itemId(1), itemId(2), itemId(3)]);
    expect(q('[data-find-more]')).toBeNull();
  });

  it('keeps the rows when "Show more" fails, and starts again when the cursor is no longer good', async () => {
    const { calls } = await open((_call, index) => {
      if (index === 0) return page([item(1)], { next: 'c1' });
      if (index === 1) return new DaemonCallError(500, 'boom', 'boom');
      if (index === 2) return new DaemonCallError(400, 'invalid_cursor', 'bad cursor');
      return page([item(1), item(7)], { next: 'c2' });
    });
    await click(q('[data-find-more]'));
    await settle();
    expect(all('[data-find-row]')).toHaveLength(1);
    expect(q('[data-find-more-failed]')).not.toBeNull();
    await click(q('[data-find-more-failed] button'));
    await settle();
    expect(calls.map(call => call.query.get('cursor'))).toEqual([null, 'c1', 'c1', null]);
    expect(all('[data-find-row]')).toHaveLength(2);
  });
});

describe('lists that are late or failed', () => {
  it('says so in one quiet line with the name, and still shows every row', async () => {
    await open(() =>
      page([item(1), item(2, { list: { id: 'mcp', name: 'MCP Registry', type: 'public' } })], {
        lists: [list('mine'), list('mcp', { state: 'late', readAt: '2026-12-20T09:00:00Z' })],
      }),
    );
    expect(q('[data-find-lines]')?.textContent).toBe('MCP Registry is late: last read 3 hours ago.');
    expect(all('[data-find-row]')).toHaveLength(2);
    expect(q('[data-find-lines] [role="alert"]')).toBeNull();
  });
});

describe('with nothing to show', () => {
  it('first run: one sentence, and Add a registry', async () => {
    const view = await open(() => page([], { lists: [] }));
    expect(q('[data-find-empty]')?.dataset.findEmpty).toBe('first-run');
    expect(q('[data-find-empty] [data-empty-ferret]')?.getAttribute('data-empty-ferret')).toBe('wave');
    expect(q('[data-find-status]')?.textContent).toBe('');
    await click(q('[data-find-next]'));
    expect(view.adds).toEqual(['add']);
  });

  it('nothing found: says what was asked, and Clear filters searches again', async () => {
    const { calls } = await open(call => (call.query.get('q') === 'zzz' ? page([]) : page([item(1)])));
    await typeInto(q('[data-find-search]'), 'zzz');
    await settle();
    expect(q('[data-find-empty]')?.textContent).toContain('Nothing matches “zzz”.');
    await click(q('[data-find-next]'));
    await settle();
    expect(calls.at(-1)?.query.get('q')).toBeNull();
    expect(all('[data-find-row]')).toHaveLength(1);
    expect((q('[data-find-search]') as HTMLInputElement).value).toBe('');
  });

  it('still indexing: says so and asks again by itself until the index is ready', async () => {
    const { calls } = await open((_call, index) =>
      index === 0
        ? new DaemonCallError(503, 'find_unavailable', 'search is not ready; try again in a moment')
        : index === 1
          ? page([], { indexing: true })
          : page([item(1)]),
    );
    expect(q('[data-find-empty]')?.dataset.findEmpty).toBe('indexing');
    expect(q('[data-empty-ferret]')).toBeNull();
    for (let turn = 0; turn < 8 && calls.length < 3; turn += 1) {
      await interact(async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
      });
    }
    await settle();
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(all('[data-find-row]')).toHaveLength(1);
    expect(q('[data-find-empty]')).toBeNull();
  });

  it('offline, and a machine that did not answer, each say so and offer Try again', async () => {
    const online = Object.getOwnPropertyDescriptor(globalThis.navigator, 'onLine');
    Object.defineProperty(globalThis.navigator, 'onLine', { value: false, configurable: true });
    try {
      await open(() => new Error('network'));
      expect(q('[data-find-empty]')?.dataset.findEmpty).toBe('offline');
      expect(q('[data-empty-ferret]')?.getAttribute('data-empty-ferret')).toBe('worried');
      expect(q('[data-find-next]')?.textContent).toBe('Try again');
    } finally {
      if (online === undefined) Reflect.deleteProperty(globalThis.navigator, 'onLine');
      else Object.defineProperty(globalThis.navigator, 'onLine', online);
    }
    document.body.replaceChildren();
    await open(() => new DaemonCallError(0, 'carrier', 'closed', undefined, true));
    expect(q('[data-find-empty]')?.dataset.findEmpty).toBe('unreachable');
    expect(q('[data-empty-ferret]')?.getAttribute('data-empty-ferret')).toBe('sleep');
  });
});

describe('Download', () => {
  it('opens the public review at the opened exact version, without a runtime or profile query', async () => {
    const source = { id: 'mcp', name: 'MCP Registry', type: 'public' as const };
    const searched = item(1, { kind: 'mcp', signed: false, version: '1.0.0', list: source });
    const current = { ...searched, version: '2.0.0' };
    const api = fakeClient({
      'POST /v1/registry-installs/machine/public-preview': () =>
        installPreview({ target: { scope: 'machine' }, secrets: [] }),
    });
    const { view } = await open(
      () => page([searched]),
      { installHost: { createClient: api.factory } },
      () => ({ item: current, open: { sheet: 'public-item', list: 'mcp', key: 'io.example/weather' } }),
    );
    await click(q('[data-find-download]'));
    await settle();
    expect(q('[data-registry-confirm]')).not.toBeNull();
    expect(q('[data-registry-target]')).toBeNull();
    expect(api.calls).toEqual([
      {
        method: 'POST',
        path: '/v1/registry-installs/machine/public-preview',
        body: {
          public: { type: 'list', list: 'mcp', key: 'io.example/weather', version: '2.0.0' },
          target: { scope: 'machine' },
        },
      },
    ]);
    await view.unmount();
  });
  it('says it cannot be reviewed from here when the machine names no sheet, and installs nothing', async () => {
    await open(
      () => page([item(1)]),
      {},
      () => ({ item: item(1) }),
    );
    await click(q('[data-find-download]'));
    await settle();
    expect(q('[data-find-sentence]')?.textContent).toBe(CANNOT_REVIEW);
  });

  it('asks for a fresh list when a public opening has no exact version', async () => {
    await open(
      () => page([item(1)]),
      {},
      () => ({ item: item(1), open: { sheet: 'public-item', list: 'mcp', key: 'k' } }),
    );
    await click(q('[data-find-download]'));
    await settle();
    expect(q('[data-find-sentence]')?.textContent).toBe(
      'This listing has no exact version to review. Read the list again.',
    );
  });

  it('says the same when the machine has no such route yet', async () => {
    await open(() => page([item(1)]));
    await click(q('[data-find-download]'));
    await settle();
    expect(q('[data-find-sentence]')?.textContent).toBe(CANNOT_REVIEW);
  });

  it("says why a registry cannot be opened, in the registry's own words", async () => {
    const sentence = 'That registry is locked.';
    await open(() => page([item(1)]), { open: async (): Promise<Opening> => ({ kind: 'sentence', sentence }) });
    await click(q('[data-find-download]'));
    await settle();
    expect(q('[data-find-sentence]')?.textContent).toBe(sentence);
  });
});

describe('keyboard', () => {
  it('moves from the search box into the rows and between them with the arrow keys', async () => {
    await open(() => page([item(1), item(2)]));
    const search = q('[data-find-search]') as HTMLInputElement;
    search.focus();
    await interact(() => {
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    const buttons = all('[data-find-download]');
    expect(document.activeElement).toBe(buttons[0] ?? null);
    await interact(() => {
      buttons[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(buttons[1] ?? null);
    await interact(() => {
      buttons[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      buttons[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(document.activeElement).toBe(search);
  });

  it('names every control for a screen reader', async () => {
    await open(() => page([item(1, { name: 'pdf-forms' })]));
    expect(q('search label')?.textContent).toBe('Search every list');
    expect(q('[data-find-download]')?.textContent).toBe('Download pdf-forms');
    expect(q('[aria-label="Results"]')?.tagName).toBe('UL');
    expect(q('[data-find-status]')?.getAttribute('aria-live')).toBe('polite');
  });
});
