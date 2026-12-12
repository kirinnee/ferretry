import { beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { CatalogsSurface } from '../../../../app/features/catalogs/catalogs-surface.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/catalog-client.ts';
import {
  CATALOG,
  catalogChanges,
  DIGEST,
  ITEM,
  itemPreview,
  ownedCatalog,
  sharedItem,
} from '../support/catalog-views.ts';
import { mount } from '@ferretry/app/testing';
import { click, settle, typeInto } from '../support/dom-form.ts';
import { healthOf } from '../support/health.ts';
import { deferred } from '../support/shared-screens.ts';

/** Earlier files in the same run can leave screens behind, and the queries here read the whole document. */
beforeEach(() => {
  document.body.replaceChildren();
});

const connection = daemonConnection({ daemonId: 'alpha' });
const AT = '2026-10-31T09:00:00.000Z';
const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const MCP_ITEM = `itm_${'m'.repeat(22)}`;
const OLD_ITEM = `itm_${'o'.repeat(22)}`;
const DETAIL = '/v1/catalogs?sourceState=1';

const version = { version: 1, digest: DIGEST, size: 2048, publishedAt: AT };
const rich = (state: Record<string, unknown> = {}) =>
  ownedCatalog({
    description: 'Shared with the team.',
    items: [
      {
        itemId: ITEM,
        kind: 'skill',
        name: 'pdf-tools',
        summary: 'Split PDFs',
        source: { kind: 'skill', path: '/home/k/.claude/skills/pdf-tools/SKILL.md' },
        versions: [version],
        sourceState: 'changed',
        ...state,
      },
      {
        itemId: MCP_ITEM,
        kind: 'mcp',
        name: 'acme-mcp',
        summary: 'Acme',
        source: { kind: 'mcp', id: 'acme', name: 'acme' },
        versions: [version],
        sourceState: 'unavailable',
        sourceNote: 'The server is not set up here.',
      },
      {
        itemId: OLD_ITEM,
        kind: 'skill',
        name: 'old-one',
        summary: 'Gone',
        source: { kind: 'skill', path: '/x/SKILL.md' },
        versions: [version],
        withdrawnAt: AT,
      },
    ],
  });

async function open(handlers: Parameters<typeof fakeClient>[0], extra: Record<string, unknown> = {}) {
  const fake = fakeClient(handlers);
  const saved: Array<{ name: string; text: string }> = [];
  const view = await mount(
    <CatalogsSurface
      connection={connection}
      createClient={fake.factory}
      saveFile={(name, text) => saved.push({ name, text })}
      {...extra}
    />,
  );
  await settle();
  return { fake, view, saved };
}

const tap = async (selector: string) => {
  await click(q(selector));
  await settle();
};

describe('CatalogsSurface list', () => {
  it('says there are none yet', async () => {
    const { view } = await open({ 'GET /v1/catalogs': () => ({ catalogs: [] }) });
    expect(q('[data-catalogs-empty]')).not.toBeNull();
    await view.unmount();
  });

  it('lists catalogs with counts and does not ask for source state', async () => {
    const { fake, view } = await open({ 'GET /v1/catalogs': () => ({ catalogs: [rich()] }) });
    expect(q('[data-catalogs-list]')?.textContent).toContain('Team skills');
    expect(q('[data-catalogs-list]')?.textContent).toContain('2 items · revision 4');
    expect(fake.calls.map(call => call.path)).toEqual(['/v1/catalogs']);
    await view.unmount();
  });

  it('says Sharing is off, with no failing buttons', async () => {
    const { view } = await open({
      'GET /v1/catalogs': () => {
        throw new DaemonCallError(403, 'grant_device_not_granted', 'no');
      },
    });
    expect(q('[data-sharing-off]')).not.toBeNull();
    expect(q('[data-catalog-more]')).toBeNull();
    expect(q('[data-catalog-link-input]')).toBeNull();
    await view.unmount();
  });

  it('shows another failure and reads again on Try again', async () => {
    let broken = true;
    const { fake, view } = await open({
      'GET /v1/catalogs': () => {
        if (broken) throw new DaemonCallError(500, 'x', 'boom');
        return { catalogs: [] };
      },
    });
    expect(q('[data-catalog-failure]')).not.toBeNull();
    broken = false;
    await tap('[data-catalog-preview-again]');
    expect(q('[data-catalogs-empty]')).not.toBeNull();
    // e-retry: the page's own read is unmarked; the Try again read is the person's press, so a passkey prompt can open.
    expect(fake.calls.map(call => call.quiet)).toEqual([undefined, false]);
    await view.unmount();
  });

  it('has no subscribe field and no install from a file: they belong to Subscriptions', async () => {
    const { view } = await open({ 'GET /v1/catalogs': () => ({ catalogs: [] }) });
    expect(q('[data-catalog-link-input]')).toBeNull();
    expect(q('[data-catalog-more]')).toBeNull();
    await view.unmount();
  });
});

describe('CatalogsSurface detail', () => {
  const both = (change: Parameters<typeof fakeClient>[0] = {}) => ({
    'GET /v1/catalogs': () => ({ catalogs: [rich()] }),
    [`GET ${DETAIL}`]: () => ({ catalogs: [rich()] }),
    ...change,
  });

  it('opens + Publish skills on this catalog with the machine’s skills, and closes it', async () => {
    const { view } = await open(both(), {
      loadMachineSkills: async () => [
        {
          name: 'lint-fix',
          description: 'Fix the lint',
          harness: 'claude',
          scope: 'user',
          path: '/home/k/.claude/skills/lint-fix/SKILL.md',
          runtimes: ['claude-work'],
        },
      ],
    });
    await tap('[data-catalog-open]');
    await tap('[data-catalog-publish-skills]');
    expect(q('[data-catalog-sheet="publish-skills"]')?.textContent).toContain('Publish skills in Team skills');
    expect(q('[data-publish-pick="lint-fix"]')).not.toBeNull();
    await tap('button[aria-label="Close Publish skills"]');
    expect(q('[data-catalog-sheet="publish-skills"]')).toBeNull();
    await view.unmount();
  });

  it('shows items with versions and states, and goes back', async () => {
    const { fake, view } = await open(both());
    await tap('[data-catalog-open]');
    expect(fake.calls.some(call => call.path === DETAIL)).toBe(true);
    const detail = q('[data-catalog-detail]')?.textContent ?? '';
    expect(detail).toContain('Shared with the team.');
    expect(detail).toContain('signed as kirin-box');
    expect(detail).toContain('Source changed');
    expect(detail).toContain('Source not found: The server is not set up here.');
    expect(detail).toContain('Withdrawn');
    expect(q('[data-catalog-version]')?.textContent).toContain('Version 1');
    expect(q('[data-catalog-withdraw="old-one"]')).toBeNull();
    await tap('[data-catalog-back]');
    expect(q('[data-catalogs-list]')).not.toBeNull();
    await view.unmount();
  });

  it('says a catalog is gone when it vanished, and goes back', async () => {
    let gone = false;
    const { view } = await open(
      both({
        [`GET ${DETAIL}`]: () => ({ catalogs: gone ? [] : [rich()] }),
        [`PATCH /v1/catalogs/${CATALOG}`]: () => {
          gone = true;
          return ownedCatalog();
        },
      }),
    );
    await tap('[data-catalog-open]');
    await tap('[data-catalog-rename]');
    await typeInto(q('[data-catalog-rename-form] input'), 'Other');
    await tap('[data-catalog-rename-save]');
    expect(q('[data-catalog-gone]')).not.toBeNull();
    await click(q('[data-catalog-gone] button'));
    expect(q('[data-catalogs-list]')).not.toBeNull();
    await view.unmount();
  });

  it('exports the signed file and names it', async () => {
    const file = { shape: 'signed' };
    const { saved, view } = await open(both({ [`POST /v1/catalogs/${CATALOG}/export`]: () => file }));
    await tap('[data-catalog-open]');
    await tap('[data-catalog-export]');
    expect(saved).toEqual([{ name: 'Team-skills.catalog.json', text: JSON.stringify(file) }]);
    expect(q('[data-catalog-note]')?.textContent).toContain('Saved Team-skills.catalog.json.');
    await view.unmount();
  });

  it('shows a failed export in words', async () => {
    const { view } = await open(
      both({
        [`POST /v1/catalogs/${CATALOG}/export`]: () => {
          throw new DaemonCallError(500, 'x', 'boom');
        },
      }),
    );
    await tap('[data-catalog-open]');
    await tap('[data-catalog-export]');
    expect(q('[data-catalog-failure]')).not.toBeNull();
    await view.unmount();
  });

  it('shows Sharing off if a write is refused for the grant', async () => {
    const { view } = await open(
      both({
        [`POST /v1/catalogs/${CATALOG}/export`]: () => {
          throw new DaemonCallError(403, 'grant_device_not_granted', 'no');
        },
      }),
    );
    await tap('[data-catalog-open]');
    await tap('[data-catalog-export]');
    expect(q('[data-sharing-off]')).not.toBeNull();
    await view.unmount();
  });

  it('renames only what changed, and can cancel', async () => {
    const { fake, view } = await open(
      both({ [`PATCH /v1/catalogs/${CATALOG}`]: () => ownedCatalog({ name: 'Better' }) }),
    );
    await tap('[data-catalog-open]');
    await tap('[data-catalog-rename]');
    expect(q('[data-catalog-rename-save]')?.hasAttribute('disabled')).toBe(true);
    await click([...document.querySelectorAll('[data-catalog-rename-form] button')].at(-1) ?? null);
    expect(q('[data-catalog-rename-form]')).toBeNull();
    await tap('[data-catalog-rename]');
    await typeInto(q('[data-catalog-rename-form] input'), ' Better ');
    await tap('[data-catalog-rename-save]');
    expect(fake.calls.find(call => call.method === 'PATCH')?.body).toEqual({ name: 'Better' });
    expect(q('[data-catalog-rename-form]')).toBeNull();
    await view.unmount();
  });

  it('changes the description alone', async () => {
    const { fake, view } = await open(both({ [`PATCH /v1/catalogs/${CATALOG}`]: () => ownedCatalog() }));
    await tap('[data-catalog-open]');
    await tap('[data-catalog-rename]');
    const area = q('[data-catalog-rename-form] textarea') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(area, 'New words');
    area.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    await tap('[data-catalog-rename-save]');
    expect(fake.calls.find(call => call.method === 'PATCH')?.body).toEqual({ description: 'New words' });
    await view.unmount();
  });

  it('asks before withdrawing, and can keep the item', async () => {
    const { fake, view } = await open(
      both({ [`DELETE /v1/catalogs/${CATALOG}/items/${MCP_ITEM}`]: () => ({ itemId: MCP_ITEM }) }),
    );
    await tap('[data-catalog-open]');
    await tap('[data-catalog-withdraw="acme-mcp"]');
    expect(document.body.textContent).toContain('Withdraw acme-mcp?');
    const keep = [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')].find(
      b => b.textContent === 'Keep it',
    );
    await click(keep ?? null);
    expect(q('[data-catalog-withdraw-yes]')).toBeNull();
    await tap('[data-catalog-withdraw="acme-mcp"]');
    await tap('[data-catalog-withdraw-yes]');
    expect(fake.calls.some(call => call.method === 'DELETE')).toBe(true);
    await view.unmount();
  });

  it('asks in words before deleting, and can keep the catalog', async () => {
    const { fake, view } = await open(both({ [`DELETE /v1/catalogs/${CATALOG}`]: () => ({ catalogId: CATALOG }) }));
    await tap('[data-catalog-open]');
    await tap('[data-catalog-delete]');
    expect(q('[data-catalog-delete-confirm]')?.textContent).toContain('This cannot be undone.');
    const keep = [...document.querySelectorAll<HTMLElement>('[data-catalog-delete-confirm] button')].find(
      b => b.textContent === 'Keep it',
    );
    await click(keep ?? null);
    expect(q('[data-catalog-delete-confirm]')).toBeNull();
    await tap('[data-catalog-delete]');
    await tap('[data-catalog-delete-yes]');
    expect(fake.calls.some(call => call.method === 'DELETE')).toBe(true);
    expect(q('[data-catalogs-list]')).not.toBeNull();
    await view.unmount();
  });

  it('publishes an update for a changed source through the preview', async () => {
    const { fake, view } = await open(
      both({
        [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => itemPreview({ version: 2 }),
        [`POST /v1/catalogs/${CATALOG}/items/${ITEM}/versions`]: () => ({
          itemId: ITEM,
          kind: 'skill',
          name: 'pdf-tools',
          itemVersion: 2,
          digest: DIGEST,
        }),
      }),
    );
    await tap('[data-catalog-open]');
    expect(document.body.textContent).toContain('freezes a new version');
    await tap('[data-catalog-publish="pdf-tools"]');
    await tap('[data-catalog-preview]');
    expect(fake.calls.at(-1)?.body).toEqual({ itemId: ITEM });
    await tap('[data-catalog-add]');
    expect(q('[data-catalog-landed]')?.textContent).toContain('version 2');
    await tap('[data-catalog-done]');
    expect(q('[data-catalog-sheet]')).toBeNull();
    await view.unmount();
  });

  it('leaves people and codes to the Sharing page: the list carries no People button', async () => {
    const { view } = await open(
      both({ 'GET /v1/catalog-members': () => ({ members: [] }), 'GET /v1/catalog-shares': () => ({ shares: [] }) }),
    );
    expect(q('[data-catalogs-list]')).not.toBeNull();
    expect(q('[data-catalogs-people]')).toBeNull();
    await view.unmount();
  });

  it('opens the share sheet from a catalog and closes it', async () => {
    const { view } = await open(both({ 'GET /v1/catalog-members': () => ({ members: [] }) }));
    await tap('[data-catalog-open]');
    expect(q('[data-catalog-share]')?.textContent).toContain('Invite people…');
    await tap('[data-catalog-share]');
    expect(q('[data-catalog-sheet="share"]')).not.toBeNull();
    await tap('[aria-label="Close the invite sheet"]');
    expect(q('[data-catalog-sheet="share"]')).toBeNull();
    await view.unmount();
  });

  it('publishes an update for an MCP item', async () => {
    const changed = (state: string) =>
      rich({ sourceState: 'unchanged' }).items.map(item =>
        item.kind === 'mcp' ? { ...item, sourceState: state } : item,
      );
    const both2 = ownedCatalog({ items: changed('changed') });
    const { fake, view } = await open({
      'GET /v1/catalogs': () => ({ catalogs: [both2] }),
      [`GET ${DETAIL}`]: () => ({ catalogs: [both2] }),
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => itemPreview(),
    });
    await tap('[data-catalog-open]');
    expect(q('[data-catalog-publish="pdf-tools"]')).toBeNull();
    await tap('[data-catalog-publish="acme-mcp"]');
    await tap('[data-catalog-preview]');
    expect(fake.calls.at(-1)?.body).toEqual({ itemId: MCP_ITEM });
    await view.unmount();
  });
});

describe('CatalogsSurface versions', () => {
  const ITEM_PATH = `/v1/catalog-items/${ITEM}`;
  const versioned = (features: string[]) => ({
    'GET /v1/catalogs': () => ({ catalogs: [rich()] }),
    [`GET ${DETAIL}`]: () => ({ catalogs: [rich()] }),
    'GET /v1/health': () => healthOf('1.0.0', features),
    [`GET ${ITEM_PATH}`]: () => sharedItem(),
    'GET /v1/catalog-members': () => ({ members: [] }),
  });

  it('opens the versions of a live item, and not of a withdrawn one', async () => {
    const { view } = await open(versioned(['catalogs.items.1', 'catalogs.versions.1']));
    await tap('[data-catalog-open]');
    expect(q('[data-catalog-versions="old-one"]')).toBeNull();
    await tap('[data-catalog-versions="pdf-tools"]');
    expect(q('[data-catalog-sheet="versions"]')).not.toBeNull();
    expect(q('[data-version="2"]')).not.toBeNull();
    expect(q('[data-version-retire]')).not.toBeNull();
    await click(q('[aria-label="Close Versions"]'));
    expect(q('[data-catalog-sheet="versions"]')).toBeNull();
    await view.unmount();
  });

  it('offers the writes with versions.2, and reads the list again after one', async () => {
    let reads = 0;
    const { view } = await open({
      ...versioned(['catalogs.items.1', 'catalogs.versions.1', 'catalogs.versions.2']),
      [`GET ${DETAIL}`]: () => {
        reads += 1;
        return { catalogs: [rich()] };
      },
      [`PATCH ${ITEM_PATH}/versions/1`]: () => ({ itemId: ITEM, version: 1, changed: true, catalogs: [] }),
    });
    await tap('[data-catalog-open]');
    const before = reads;
    await tap('[data-catalog-versions="pdf-tools"]');
    await tap('[data-version-retire="1"]');
    await tap('[data-version-confirm-yes]');
    expect(reads).toBeGreaterThan(before);
    await view.unmount();
  });

  it('shows the changes before publishing an update', async () => {
    const { view } = await open({
      ...versioned(['catalogs.items.1', 'catalogs.versions.1']),
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => itemPreview({ version: 2, changes: catalogChanges() }),
    });
    await tap('[data-catalog-open]');
    await tap('[data-catalog-publish="pdf-tools"]');
    await tap('[data-catalog-preview]');
    expect(q('[data-changes-view]')).not.toBeNull();
    await view.unmount();
  });
});

describe('waiting actions show a spinner (B5-24)', () => {
  const both = (change: Parameters<typeof fakeClient>[0] = {}) => ({
    'GET /v1/catalogs': () => ({ catalogs: [rich()] }),
    [`GET ${DETAIL}`]: () => ({ catalogs: [rich()] }),
    ...change,
  });

  it('export: only that button spins, a second press sends nothing more, and it stops when the file is saved', async () => {
    const reply = deferred<unknown>();
    const { fake, saved, view } = await open(both({ [`POST /v1/catalogs/${CATALOG}/export`]: () => reply.promise }));
    await tap('[data-catalog-open]');
    await click(q('[data-catalog-export]'));
    await click(q('[data-catalog-export]'));
    expect(q('[data-catalog-export]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('[data-catalog-export]')?.textContent).toContain('Saving the file…');
    expect(q('[data-catalog-publish-skills]')?.getAttribute('aria-busy')).toBeNull();
    expect(fake.calls.filter(call => call.path.endsWith('/export'))).toHaveLength(1);
    reply.resolve({ shape: 'signed' });
    await settle();
    expect(q('[data-catalog-export]')?.getAttribute('aria-busy')).toBeNull();
    expect(q('[data-catalog-export]')?.textContent).toContain('Export file');
    expect(saved).toHaveLength(1);
    await view.unmount();
  });

  it('delete: the spinner stops on a refusal, and the reason is shown', async () => {
    const reply = deferred<unknown>();
    const { view } = await open(both({ [`DELETE /v1/catalogs/${CATALOG}`]: () => reply.promise }));
    await tap('[data-catalog-open]');
    await tap('[data-catalog-delete]');
    await click(q('[data-catalog-delete-yes]'));
    expect(q('[data-catalog-delete-yes]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('[data-catalog-delete-yes]')?.textContent).toContain('Deleting…');
    reply.promise.catch(() => undefined);
    reply.reject(new DaemonCallError(500, 'x', 'boom'));
    await settle();
    expect(q('[data-catalog-delete-yes]')).toBeNull();
    expect(q('[data-catalog-failure]')).not.toBeNull();
    expect(q('[aria-busy="true"]')).toBeNull();
    await view.unmount();
  });
});
