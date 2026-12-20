import { describe, expect, test } from 'bun:test';
import { ItemController } from '../../../../cli/lib/item/controller.ts';
import { ClientItemGateway } from '../../../../cli/lib/item/gateway.ts';
import type { IItemGateway } from '../../../../cli/lib/item/ports.ts';
import { NOT_REVIEWABLE, listNotes, renderFindItem, renderFindPage } from '../../../../cli/lib/item/render.ts';
import type { RegistryFindAnswer, RegistryFindOpened } from '../../../../contract/index.ts';
import { item, list, page } from '../../app/support/find-fake.ts';

const PUBLISHER = `fy_daemon_${'p'.repeat(43)}`;
const open = {
  sheet: 'shared-item',
  publisher: PUBLISHER,
  registryId: `cat_${'r'.repeat(22)}`,
  itemId: `itm_${'i'.repeat(22)}`,
} as const;

function controller(answers: { find?: RegistryFindAnswer; opened?: RegistryFindOpened } = {}) {
  const queries: unknown[] = [];
  const out: string[] = [];
  const codes: number[] = [];
  const gateway: IItemGateway = {
    find: async query => {
      queries.push(query);
      return answers.find ?? page([]);
    },
    open: async () => answers.opened ?? { item: item(1) },
  };
  return {
    queries,
    out,
    codes,
    controller: new ItemController(gateway, { report: m => out.push(m), setExitCode: c => codes.push(c) }, 'fy'),
  };
}

describe('fy item ls', () => {
  test('sends only what was asked for, and prints rows with their list, signed and downloaded words', async () => {
    const {
      controller: c,
      queries,
      out,
    } = controller({
      find: page([
        item(1, { name: 'pdf-forms', summary: 'Fill in PDF forms', installed: true, version: '1.2.0' }),
        item(2, {
          kind: 'mcp',
          name: 'pdf-tools',
          signed: false,
          screens: true,
          list: { id: 'mcp', name: 'MCP Registry', type: 'public' },
        }),
      ]),
    });
    await c.list({ type: 'skill', search: 'pdf', downloaded: true, limit: '20' });
    expect(queries).toEqual([{ q: 'pdf', kind: 'skill', installed: 'true', limit: '20' }]);
    expect(out[0]).toContain('skill  pdf-forms 1.2.0');
    expect(out[0]).toContain('Fill in PDF forms');
    expect(out[0]).toContain('from Mine (your registry) · signed · downloaded');
    expect(out[0]).toContain('from MCP Registry (public list) · not signed by a person · has screens');
  });

  test('says late lists, indexing and the command for the next page, and says when nothing was found', async () => {
    const { controller: c, out } = controller({
      find: page([item(1)], {
        next: 'cur',
        indexing: true,
        lists: [list('mine'), list('mcp', { state: 'late', readAt: '2026-12-20T09:00:00Z' })],
      }),
    });
    await c.list({ search: 'a b', type: 'skill', list: 'mine', downloaded: true, limit: '5' });
    expect(out[0]).toContain('MCP Registry is late: last read 2026-12-20T09:00:00Z.');
    expect(out[0]).toContain('Still indexing');
    expect(out[0]).toContain(
      "More: fy item ls --type skill --search 'a b' --list mine --downloaded --limit 5 --cursor cur",
    );
    const empty = controller();
    await empty.controller.list({});
    expect(empty.out[0]).toBe('Nothing found.');
  });

  test('prints the payload with --json, and refuses a kind or a limit it cannot send', async () => {
    const { controller: c, out } = controller({ find: page([item(1)]) });
    await c.list({ json: true });
    expect(JSON.parse(out[0] ?? '').items).toHaveLength(1);
    await expect(c.list({ type: 'nope' })).rejects.toThrow('--type is one of mcp, skill, tool, plugin');
    for (const limit of ['0', '201', 'x', '5.5'])
      await expect(c.list({ limit })).rejects.toThrow('--limit is a whole number from 1 to 200');
  });
});

describe('fy item show and get', () => {
  test('show prints the item page, and says whether it can be reviewed', async () => {
    const reviewable = controller({
      opened: { item: item(1, { name: 'pdf-forms', installed: true, update: true }), open },
    });
    await reviewable.controller.show('fit_x');
    expect(reviewable.out[0]).toContain('pdf-forms');
    expect(reviewable.out[0]).toContain('update available');
    expect(reviewable.out[0]).toContain('can be reviewed and downloaded in the app');
    const bare = controller({ opened: { item: item(2) } });
    await bare.controller.show('fit_x');
    expect(bare.out[0]).toContain(NOT_REVIEWABLE);
    // A public list's item has a target but no review yet (RG-5): it says the same sentence a row does.
    const publicOne = controller({ opened: { item: item(3), open: { sheet: 'public-item', list: 'mcp', key: 'k' } } });
    await publicOne.controller.show('fit_x');
    expect(publicOne.out[0]).toContain(NOT_REVIEWABLE);
    expect(publicOne.out[0]).not.toContain('can be reviewed and downloaded');
    const json = controller({ opened: { item: item(2) } });
    await json.controller.show('fit_x', { json: true });
    expect(JSON.parse(json.out[0] ?? '').item.name).toBe('skill-2');
  });

  test('get says where to review and installs nothing; an item with no sheet exits 1', async () => {
    const reviewable = controller({ opened: { item: item(1, { name: 'pdf-forms' }), open } });
    await reviewable.controller.get('fit_x');
    expect(reviewable.out[0]).toContain('open Find, search "pdf-forms" and choose Download');
    expect(reviewable.codes).toEqual([]);
    const bare = controller({ opened: { item: item(2) } });
    await bare.controller.get('fit_x');
    expect(bare.out).toEqual([NOT_REVIEWABLE]);
    expect(bare.codes).toEqual([1]);
    const publicOne = controller({ opened: { item: item(3), open: { sheet: 'public-item', list: 'mcp', key: 'k' } } });
    await publicOne.controller.get('fit_x');
    expect(publicOne.out).toEqual([NOT_REVIEWABLE]);
    expect(publicOne.codes).toEqual([1]);
  });

  test('the next-page hint quotes what a person typed so it round-trips through a shell', async () => {
    const { controller: c, out } = controller({ find: page([item(1)], { next: 'c u' }) });
    await c.list({ search: "it's $HOME" });
    expect(out[0]).toContain("--search 'it'\"'\"'s $HOME' --cursor 'c u'");
  });
});

describe('the gateway', () => {
  test('names the manifest routes, sends only the given fields, and parses what comes back', async () => {
    const sent: unknown[] = [];
    const gateway = new ClientItemGateway({
      call: async (route: string, init?: unknown) => {
        sent.push([route, init]);
        return (route === 'GET /v1/registry-find' ? page([item(1)]) : { item: item(1), open }) as never;
      },
    });
    expect((await gateway.find({})).items).toHaveLength(1);
    await gateway.find({ q: 'pdf', kind: 'mcp' });
    expect((await gateway.open('fit_a')).open?.sheet).toBe('shared-item');
    expect(sent).toEqual([
      ['GET /v1/registry-find', {}],
      ['GET /v1/registry-find', { query: { q: 'pdf', kind: 'mcp' } }],
      ['GET /v1/registry-find/:id', { params: { id: 'fit_a' } }],
    ]);
  });

  test('refuses a query or an answer the contract would not', async () => {
    const gateway = new ClientItemGateway({ call: async () => ({ items: 'no' }) as never });
    await expect(gateway.find({ kind: 'nope' })).rejects.toThrow();
    await expect(gateway.find({})).rejects.toThrow();
    await expect(gateway.open('fit_a')).rejects.toThrow();
  });
});

describe('the words', () => {
  test('a ready list says nothing; a failed one says why', () => {
    expect(listNotes([list('mine')])).toEqual([]);
    expect(
      listNotes([list('mine', { note: 'Only the first 5000 items.' }), list('mcp', { state: 'late', note: 'Slow.' })]),
    ).toEqual(['Mine: Only the first 5000 items.', 'MCP Registry is late: it has not been read yet. Slow.']);
    expect(listNotes([list('mcp', { state: 'failed', note: 'It did not answer.' })])).toEqual([
      'MCP Registry could not be read: it has not been read yet. It did not answer.',
    ]);
    expect(renderFindPage(page([]), () => 'x')).toBe('Nothing found.');
    expect(renderFindItem({ item: item(1, { version: '2.0.0', summary: undefined }) })).toContain(
      'skill-1 2.0.0 · skill',
    );
  });
});
