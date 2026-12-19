import { describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { AddToCatalogSheet } from '../../../../app/features/catalogs/add-to-catalog-sheet.tsx';
import { FailureLine, SharingOffPanel } from '../../../../app/features/catalogs/catalog-parts.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/catalog-client.ts';
import {
  catalogChanges,
  CATALOG,
  DIGEST,
  ITEM,
  itemPreview,
  ownedCatalog,
  sharedItem,
} from '../support/catalog-views.ts';
import { click, settle, typeInto } from '../support/dom-form.ts';
import { mount, must } from '@ferretry/app/testing';
import { choose as chooseOption } from '../support/select-box.ts';
import { deferred } from '../support/shared-screens.ts';

const connection = daemonConnection({ daemonId: 'alpha' });
const source = { kind: 'skill', skill: '/home/k/.claude/skills/pdf-tools/SKILL.md' } as const;
const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);

const published = { itemId: ITEM, kind: 'skill', name: 'pdf-tools', itemVersion: 3, digest: DIGEST };
const list =
  (...catalogs: ReturnType<typeof ownedCatalog>[]) =>
  () => ({ catalogs });

async function open(handlers: Parameters<typeof fakeClient>[0], extra: Record<string, unknown> = {}) {
  const fake = fakeClient(handlers);
  const closed: string[] = [];
  const view = await mount(
    <AddToCatalogSheet
      connection={connection}
      source={source}
      label="pdf-tools"
      createClient={fake.factory}
      onClose={() => closed.push('closed')}
      {...extra}
    />,
  );
  await settle();
  return { fake, view, closed };
}

describe('parts', () => {
  it('says Sharing is off with the one command', async () => {
    const view = await mount(<SharingOffPanel />);
    expect(view.container.querySelector('[data-sharing-off]')?.textContent).toContain('fy device grant');
    await view.unmount();
  });

  it('fills the command with this device when Access names it', async () => {
    const thisDeviceId = `fy_device_id_${'a'.repeat(22)}`;
    const fake = fakeClient({ 'GET /v1/pair/devices': () => ({ devices: [], hostLocal: false, thisDeviceId }) });
    const view = await mount(<SharingOffPanel connection={connection} createClient={fake.factory} />);
    await settle();
    const text = view.container.querySelector('[data-sharing-off]')?.textContent ?? '';
    expect(text).toContain(`fy device grant ${thisDeviceId} sharing --use`);
    expect(text).not.toContain('<device>');
    await view.unmount();
  });

  it('keeps the placeholder when the caller is not a paired device (no id)', async () => {
    const fake = fakeClient({ 'GET /v1/pair/devices': () => ({ devices: [], hostLocal: true }) });
    const view = await mount(<SharingOffPanel connection={connection} createClient={fake.factory} />);
    await settle();
    expect(view.container.querySelector('[data-sharing-off]')?.textContent).toContain('<device>');
    await view.unmount();
  });

  it('keeps the placeholder when the device cannot be read', async () => {
    const fake = fakeClient({});
    const view = await mount(<SharingOffPanel connection={connection} createClient={fake.factory} />);
    await settle();
    expect(view.container.querySelector('[data-sharing-off]')?.textContent).toContain('<device>');
    await view.unmount();
  });

  it('shows a failure with no button unless one is asked for', async () => {
    const view = await mount(<FailureLine sentence="Nope." />);
    expect(view.container.textContent).toContain('Nope.');
    expect(view.container.querySelector('[data-catalog-preview-again]')).toBeNull();
    await view.unmount();
    let again = 0;
    const second = await mount(<FailureLine sentence="Nope." again onAgain={() => (again += 1)} />);
    await click(second.container.querySelector('[data-catalog-preview-again]'));
    expect(again).toBe(1);
    await second.unmount();
  });
});

describe('AddToCatalogSheet', () => {
  it('previews into the chosen catalog, shows what is frozen, and adds bound to the previewed digest', async () => {
    const preview = itemPreview({
      warnings: [{ code: 'carries-scripts', text: 'It carries a script.' }],
      problems: [{ subject: 'big.bin', reason: 'Too large.' }],
    });
    const { fake, view, closed } = await open({
      'GET /v1/catalogs': list(ownedCatalog()),
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => preview,
      [`POST /v1/catalogs/${CATALOG}/items`]: () => published,
    });
    expect(q('[data-catalog-add]')).toBeNull();
    await click(q('[data-catalog-preview]'));
    const body = q('[data-catalog-preview-block]');
    expect(body?.textContent).toContain('Read from /home/k/.claude/skills/pdf-tools/SKILL.md');
    expect(body?.textContent).toContain('It carries a script.');
    expect(body?.textContent).toContain('big.bin');
    expect(body?.textContent).toContain('# pdf tools');
    expect(document.body.textContent).toContain('A frozen copy is shared.');
    await click(q('[data-catalog-add]'));
    expect(fake.calls.at(-1)).toMatchObject({
      method: 'POST',
      path: `/v1/catalogs/${CATALOG}/items`,
      body: { source, digest: DIGEST },
    });
    expect(q('[data-catalog-landed]')?.textContent).toContain('Saved to Team skills as version 3.');
    await click(q('[data-catalog-done]'));
    expect(closed).toEqual(['closed']);
    await view.unmount();
  });

  it('Preview and Add each spin while they wait, once, and only the pressed one', async () => {
    const reading = deferred<ReturnType<typeof itemPreview>>();
    const saving = deferred<typeof published>();
    saving.promise.catch(() => undefined);
    const { fake, view } = await open({
      'GET /v1/catalogs': list(ownedCatalog()),
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => reading.promise,
      [`POST /v1/catalogs/${CATALOG}/items`]: () => saving.promise,
    });
    await click(q('[data-catalog-preview]'));
    await click(q('[data-catalog-preview]'));
    expect(q('[data-catalog-preview]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('[data-catalog-preview]')?.textContent).toContain('Reading…');
    expect(fake.calls.filter(call => call.path.endsWith('/items/preview'))).toHaveLength(1);
    reading.resolve(itemPreview());
    await settle();
    expect(q('[data-catalog-preview]')?.getAttribute('aria-busy')).toBeNull();
    await click(q('[data-catalog-add]'));
    await click(q('[data-catalog-add]'));
    expect(q('[data-catalog-add]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('[data-catalog-add]')?.textContent).toContain('Saving…');
    expect(q('[data-catalog-preview]')?.getAttribute('aria-busy')).toBeNull();
    expect(fake.calls.filter(call => call.method === 'POST' && call.path.endsWith('/items'))).toHaveLength(1);
    saving.reject(new DaemonCallError(500, 'x', 'boom'));
    await settle();
    expect(q('[data-catalog-add]')?.getAttribute('aria-busy')).toBeNull();
    expect(q('[data-catalog-add]')?.textContent).toBe('Add to catalog');
    expect(q('[data-catalog-failure]')).not.toBeNull();
    await view.unmount();
  });

  it('offers Preview again when the source changed since it was previewed', async () => {
    let previews = 0;
    const { view } = await open({
      'GET /v1/catalogs': list(ownedCatalog()),
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => {
        previews += 1;
        return itemPreview();
      },
      [`POST /v1/catalogs/${CATALOG}/items`]: () => {
        throw new DaemonCallError(409, 'changed_since_preview', 'changed');
      },
    });
    await click(q('[data-catalog-preview]'));
    await click(q('[data-catalog-add]'));
    expect(q('[data-catalog-failure]')).not.toBeNull();
    await click(q('[data-catalog-preview-again]'));
    expect(previews).toBe(2);
    await view.unmount();
  });

  it('says Sharing is off instead of showing buttons that fail', async () => {
    const { view } = await open({
      'GET /v1/catalogs': () => {
        throw new DaemonCallError(403, 'grant_device_not_granted', 'no');
      },
    });
    expect(q('[data-sharing-off]')).not.toBeNull();
    expect(q('[data-catalog-preview]')).toBeNull();
    await view.unmount();
  });

  it('shows another failure on reading the catalogs and can try again', async () => {
    let broken = true;
    const { view } = await open({
      'GET /v1/catalogs': () => {
        if (broken) throw new DaemonCallError(500, 'x', 'boom');
        return { catalogs: [] };
      },
    });
    expect(q('[data-catalog-failure]')).not.toBeNull();
    broken = false;
    await click(q('[data-catalog-preview-again]'));
    await settle();
    expect(q('[data-catalog-new-name]')).not.toBeNull();
    await view.unmount();
  });

  it('names the first catalog, makes it, previews into it and keeps it chosen', async () => {
    let made = false;
    const { fake, view } = await open({
      'GET /v1/catalogs': () => ({ catalogs: made ? [ownedCatalog()] : [] }),
      'POST /v1/catalogs': () => {
        made = true;
        return ownedCatalog();
      },
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => itemPreview(),
    });
    expect(document.body.textContent).toContain('You have no catalog yet.');
    expect(q('[data-catalog-preview]')?.hasAttribute('disabled')).toBe(true);
    await typeInto(q('[data-catalog-new-name]'), 'Team skills');
    await click(q('[data-catalog-preview]'));
    expect(fake.calls.map(call => `${call.method} ${call.path}`)).toContain('POST /v1/catalogs');
    expect(q('[data-catalog-preview-block]')).not.toBeNull();
    expect(q('[data-catalog-picker]')).not.toBeNull();
    await view.unmount();
  });

  it('creates a new catalog only on Add when an existing one was open to preview against', async () => {
    const second = ownedCatalog({ id: `cat_${'d'.repeat(22)}`, name: 'Fresh' });
    const { fake, view } = await open({
      'GET /v1/catalogs': list(ownedCatalog()),
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => itemPreview(),
      'POST /v1/catalogs': () => second,
      [`POST /v1/catalogs/${second.id}/items`]: () => published,
    });
    await chooseOption(must(q('[data-catalog-picker]'), 'the catalog box'), 'A new catalog…');
    await settle();
    await typeInto(q('[data-catalog-new-name]'), 'Fresh');
    await click(q('[data-catalog-preview]'));
    await click(q('[data-catalog-add]'));
    expect(fake.calls.some(call => call.path === `/v1/catalogs/${second.id}/items`)).toBe(true);
    expect(q('[data-catalog-landed]')?.textContent).toContain('Saved to Fresh');
    await view.unmount();
  });

  it('publishes an update to an item through the same preview', async () => {
    const { fake, view } = await open(
      {
        'GET /v1/catalogs': list(ownedCatalog()),
        [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => itemPreview({ version: 3 }),
        [`POST /v1/catalogs/${CATALOG}/items/${ITEM}/versions`]: () => published,
      },
      { publish: { catalogId: CATALOG, itemId: ITEM } },
    );
    expect(q('[data-catalog-picker]')).toBeNull();
    await click(q('[data-catalog-preview]'));
    expect(fake.calls.at(-1)?.body).toEqual({ itemId: ITEM });
    await click(q('[data-catalog-add]'));
    expect(fake.calls.at(-1)).toMatchObject({ body: { digest: DIGEST } });
    expect(q('[data-catalog-landed]')?.textContent).toContain('version 3');
    await view.unmount();
  });

  it('says why a preview failed, and shows nothing to add', async () => {
    const { view } = await open({
      'GET /v1/catalogs': list(ownedCatalog()),
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => {
        throw new DaemonCallError(500, 'x', 'boom');
      },
    });
    await click(q('[data-catalog-preview]'));
    expect(q('[data-catalog-failure]')).not.toBeNull();
    expect(q('[data-catalog-preview-block]')).toBeNull();
    expect(q('[data-catalog-add]')).toBeNull();
    await view.unmount();
  });

  it('says Sharing is off when the preview is the first thing refused', async () => {
    const { view } = await open({
      'GET /v1/catalogs': list(ownedCatalog()),
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => {
        throw new DaemonCallError(403, 'grant_device_not_granted', 'no');
      },
    });
    await click(q('[data-catalog-preview]'));
    expect(q('[data-sharing-off]')).not.toBeNull();
    await view.unmount();
  });

  it('previews into the other catalog when one is picked', async () => {
    const second = ownedCatalog({ id: `cat_${'e'.repeat(22)}`, name: 'Other' });
    const { fake, view } = await open({
      'GET /v1/catalogs': list(ownedCatalog(), second),
      [`POST /v1/catalogs/${second.id}/items/preview`]: () => itemPreview({ catalogId: second.id }),
    });
    await chooseOption(must(q('[data-catalog-picker]'), 'the catalog box'), 'Other · 1 item');
    await settle();
    await click(q('[data-catalog-preview]'));
    expect(fake.calls.at(-1)?.path).toBe(`/v1/catalogs/${second.id}/items/preview`);
    await view.unmount();
  });

  it('says what was saved without a catalog name when the catalog is not in the list', async () => {
    const { view } = await open(
      {
        'GET /v1/catalogs': list(),
        [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => itemPreview({ version: 3 }),
        [`POST /v1/catalogs/${CATALOG}/items/${ITEM}/versions`]: () => published,
      },
      { publish: { catalogId: CATALOG, itemId: ITEM } },
    );
    await click(q('[data-catalog-preview]'));
    await click(q('[data-catalog-add]'));
    expect(q('[data-catalog-landed]')?.textContent).toContain('Saved as version 3.');
    await view.unmount();
  });

  it('keeps Add off, and says why, when nothing is new', async () => {
    const { view } = await open({
      'GET /v1/catalogs': list(ownedCatalog()),
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () => itemPreview({ sameAsVersion: 3 }),
    });
    await click(q('[data-catalog-preview]'));
    expect(q('[data-catalog-add-reason]')?.textContent).toContain('same as version 3');
    expect(q('[data-catalog-add]')?.hasAttribute('disabled')).toBe(true);
    await view.unmount();
  });

  it('writes a hidden character in a left-out name and reason as its marker', async () => {
    const hidden = String.fromCodePoint(0x202e);
    const { view } = await open({
      'GET /v1/catalogs': list(ownedCatalog()),
      [`POST /v1/catalogs/${CATALOG}/items/preview`]: () =>
        itemPreview({ problems: [{ subject: `a${hidden}b`, reason: `no${hidden}pe` }] }),
    });
    await click(q('[data-catalog-preview]'));
    const left = q('[data-catalog-problems]');
    expect(left?.textContent).not.toContain(hidden);
    expect(left?.querySelectorAll('mark').length).toBe(2);
    await view.unmount();
  });
});

describe('FailureLine marks what it quotes', () => {
  it('writes a hidden character in a refusal as its marker', async () => {
    const raw = String.fromCodePoint(0x202e);
    const view = await mount(<FailureLine sentence={`The name ${raw}x was refused.`} />);
    expect(view.container.textContent).not.toContain(raw);
    expect(view.container.querySelectorAll('mark[data-hidden-marker]')).toHaveLength(1);
    await view.unmount();
  });
});

describe('AddToCatalogSheet publishing with versions', () => {
  const target = { publish: { catalogId: CATALOG, itemId: ITEM } };
  const ITEM_PATH = `/v1/catalog-items/${ITEM}`;
  const tools = { changes: true, makeCurrent: true };
  const previewRoute = `POST /v1/catalogs/${CATALOG}/items/preview`;
  const heads = (change: Record<string, unknown> = {}) => ({
    'GET /v1/catalogs': list(ownedCatalog()),
    [previewRoute]: () => itemPreview({ version: 4, ...change }),
  });

  it('shows what changes from the current version before confirming', async () => {
    const { view } = await open(heads({ changes: catalogChanges() }), { ...target, versionTools: tools });
    await click(q('[data-catalog-preview]'));
    expect(q('[data-changes-view]')?.getAttribute('aria-label')).toBe('What changes from the current version');
    expect(q('[data-change-flag="command"]')).not.toBeNull();
    expect(q('[data-changes-new-warnings]')).not.toBeNull();
    await view.unmount();
  });

  it('shows no changes without versions.1, and no changes for a first add', async () => {
    const plain = await open(heads({ changes: catalogChanges() }), target);
    await click(q('[data-catalog-preview]'));
    expect(q('[data-changes-view]')).toBeNull();
    await plain.view.unmount();
    const first = await open(
      { 'GET /v1/catalogs': list(ownedCatalog()), [previewRoute]: () => itemPreview({ changes: catalogChanges() }) },
      { versionTools: tools },
    );
    await click(q('[data-catalog-preview]'));
    expect(q('[data-changes-view]')).toBeNull();
    await first.view.unmount();
  });

  it('offers to make the older version current when the source is the same as one, and does it from the current one', async () => {
    const { fake, view } = await open(
      {
        ...heads({ sameAsVersion: 1 }),
        [`GET ${ITEM_PATH}`]: () => sharedItem({ current: 3 }),
        [`PUT ${ITEM_PATH}/current`]: () => ({
          itemId: ITEM,
          itemVersion: 1,
          current: 1,
          catalogs: [],
          item: sharedItem(),
        }),
      },
      { ...target, versionTools: tools },
    );
    await click(q('[data-catalog-preview]'));
    await settle();
    expect(q('[data-catalog-add-reason]')?.textContent).toBe('That is version 1. Make version 1 current instead.');
    expect(q('[data-catalog-add]')?.hasAttribute('disabled')).toBe(true);
    await click(q('[data-catalog-make-current="1"]'));
    expect(fake.calls.find(call => call.method === 'PUT')?.body).toEqual({ version: 1, from: 3 });
    expect(q('[data-catalog-made-current]')?.textContent).toContain('Version 1 is current now.');
    await click(q('[data-catalog-done]'));
    await view.unmount();
  });

  it('says it is the same and offers nothing when the same version is already current', async () => {
    const { view } = await open(
      { ...heads({ sameAsVersion: 3 }), [`GET ${ITEM_PATH}`]: () => sharedItem({ current: 3 }) },
      { ...target, versionTools: tools },
    );
    await click(q('[data-catalog-preview]'));
    await settle();
    expect(q('[data-catalog-add-reason]')?.textContent).toContain('same as version 3');
    expect(q('[data-catalog-make-current]')).toBeNull();
    await view.unmount();
  });

  it('keeps today’s sentence when the current version cannot be read, or versions.2 is off', async () => {
    const failing = await open(
      {
        ...heads({ sameAsVersion: 1 }),
        [`GET ${ITEM_PATH}`]: () => {
          throw new DaemonCallError(500, 'x', 'x');
        },
      },
      { ...target, versionTools: tools },
    );
    await click(q('[data-catalog-preview]'));
    await settle();
    expect(q('[data-catalog-add-reason]')?.textContent).toContain('same as version 1');
    expect(q('[data-catalog-make-current]')).toBeNull();
    await failing.view.unmount();
    const off = await open(heads({ sameAsVersion: 1 }), {
      ...target,
      versionTools: { changes: true, makeCurrent: false },
    });
    await click(q('[data-catalog-preview]'));
    expect(q('[data-catalog-make-current]')).toBeNull();
    await off.view.unmount();
  });

  it('shows the refusal when making it current is refused, and can look again', async () => {
    const { view } = await open(
      {
        ...heads({ sameAsVersion: 1 }),
        [`GET ${ITEM_PATH}`]: () => sharedItem({ current: 3 }),
        [`PUT ${ITEM_PATH}/current`]: () => {
          throw new DaemonCallError(409, 'current_changed', 'moved');
        },
      },
      { ...target, versionTools: tools },
    );
    await click(q('[data-catalog-preview]'));
    await settle();
    await click(q('[data-catalog-make-current]'));
    expect(q('[data-catalog-failure]')).not.toBeNull();
    expect(q('[data-catalog-preview-again]')).not.toBeNull();
    await view.unmount();
  });

  it('warns that it is the content of a retired version, and still lets the owner publish', async () => {
    const { fake, view } = await open(
      {
        ...heads({ sameAsRetiredVersion: 2 }),
        [`POST /v1/catalogs/${CATALOG}/items/${ITEM}/versions`]: () => ({ ...published, itemVersion: 4 }),
      },
      { ...target, versionTools: tools },
    );
    await click(q('[data-catalog-preview]'));
    expect(q('[data-catalog-same-as-retired="2"]')?.textContent).toContain('This is the content of retired version 2');
    expect(q('[data-catalog-add]')?.hasAttribute('disabled')).toBe(false);
    await click(q('[data-catalog-add]'));
    expect(fake.calls.at(-1)?.path).toBe(`/v1/catalogs/${CATALOG}/items/${ITEM}/versions`);
    expect(q('[data-catalog-landed]')).not.toBeNull();
    await view.unmount();
    const quiet = await open(heads({ sameAsRetiredVersion: 2 }), target);
    await click(q('[data-catalog-preview]'));
    expect(q('[data-catalog-same-as-retired]')).toBeNull();
    await quiet.view.unmount();
  });
});
