import { describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { AddToRegistrySheet } from '../../../../app/features/registries/add-to-registry-sheet.tsx';
import { FailureLine, SharingOffPanel } from '../../../../app/features/registries/registry-parts.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import {
  registryChanges,
  REGISTRY,
  DIGEST,
  ITEM,
  itemPreview,
  ownedRegistry,
  sharedItem,
} from '../support/registry-views.ts';
import { click, settle, typeInto } from '../support/dom-form.ts';
import { mount, must } from '@ferretry/app/testing';
import { choose as chooseOption } from '../support/select-box.ts';
import { deferred } from '../support/shared-screens.ts';

const connection = daemonConnection({ daemonId: 'alpha' });
const source = { kind: 'skill', skill: '/home/k/.claude/skills/pdf-tools/SKILL.md' } as const;
const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);

const published = { itemId: ITEM, kind: 'skill', name: 'pdf-tools', itemVersion: 3, digest: DIGEST };
const list =
  (...registries: ReturnType<typeof ownedRegistry>[]) =>
  () => ({ registries });

async function open(handlers: Parameters<typeof fakeClient>[0], extra: Record<string, unknown> = {}) {
  const fake = fakeClient(handlers);
  const closed: string[] = [];
  const view = await mount(
    <AddToRegistrySheet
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
    expect(view.container.querySelector('[data-registry-preview-again]')).toBeNull();
    await view.unmount();
    let again = 0;
    const second = await mount(<FailureLine sentence="Nope." again onAgain={() => (again += 1)} />);
    await click(second.container.querySelector('[data-registry-preview-again]'));
    expect(again).toBe(1);
    await second.unmount();
  });
});

describe('AddToRegistrySheet', () => {
  it('previews into the chosen registry, shows what is frozen, and adds bound to the previewed digest', async () => {
    const preview = itemPreview({
      warnings: [{ code: 'carries-scripts', text: 'It carries a script.' }],
      problems: [{ subject: 'big.bin', reason: 'Too large.' }],
    });
    const { fake, view, closed } = await open({
      'GET /v1/registries': list(ownedRegistry()),
      [`POST /v1/registries/${REGISTRY}/items/preview`]: () => preview,
      [`POST /v1/registries/${REGISTRY}/items`]: () => published,
    });
    expect(q('[data-registry-add]')).toBeNull();
    await click(q('[data-registry-preview]'));
    const body = q('[data-registry-preview-block]');
    expect(body?.textContent).toContain('Read from /home/k/.claude/skills/pdf-tools/SKILL.md');
    expect(body?.textContent).toContain('It carries a script.');
    expect(body?.textContent).toContain('big.bin');
    expect(body?.textContent).toContain('# pdf tools');
    expect(document.body.textContent).toContain('A frozen copy is shared.');
    await click(q('[data-registry-add]'));
    expect(fake.calls.at(-1)).toMatchObject({
      method: 'POST',
      path: `/v1/registries/${REGISTRY}/items`,
      body: { source, digest: DIGEST },
    });
    expect(q('[data-registry-landed]')?.textContent).toContain('Saved to Team skills as version 3.');
    await click(q('[data-registry-done]'));
    expect(closed).toEqual(['closed']);
    await view.unmount();
  });

  it('Preview and Add each spin while they wait, once, and only the pressed one', async () => {
    const reading = deferred<ReturnType<typeof itemPreview>>();
    const saving = deferred<typeof published>();
    saving.promise.catch(() => undefined);
    const { fake, view } = await open({
      'GET /v1/registries': list(ownedRegistry()),
      [`POST /v1/registries/${REGISTRY}/items/preview`]: () => reading.promise,
      [`POST /v1/registries/${REGISTRY}/items`]: () => saving.promise,
    });
    await click(q('[data-registry-preview]'));
    await click(q('[data-registry-preview]'));
    expect(q('[data-registry-preview]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('[data-registry-preview]')?.textContent).toContain('Reading…');
    expect(fake.calls.filter(call => call.path.endsWith('/items/preview'))).toHaveLength(1);
    reading.resolve(itemPreview());
    await settle();
    expect(q('[data-registry-preview]')?.getAttribute('aria-busy')).toBeNull();
    await click(q('[data-registry-add]'));
    await click(q('[data-registry-add]'));
    expect(q('[data-registry-add]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('[data-registry-add]')?.textContent).toContain('Saving…');
    expect(q('[data-registry-preview]')?.getAttribute('aria-busy')).toBeNull();
    expect(fake.calls.filter(call => call.method === 'POST' && call.path.endsWith('/items'))).toHaveLength(1);
    saving.reject(new DaemonCallError(500, 'x', 'boom'));
    await settle();
    expect(q('[data-registry-add]')?.getAttribute('aria-busy')).toBeNull();
    expect(q('[data-registry-add]')?.textContent).toBe('Add to registry');
    expect(q('[data-registry-failure]')).not.toBeNull();
    await view.unmount();
  });

  it('offers Preview again when the source changed since it was previewed', async () => {
    let previews = 0;
    const { view } = await open({
      'GET /v1/registries': list(ownedRegistry()),
      [`POST /v1/registries/${REGISTRY}/items/preview`]: () => {
        previews += 1;
        return itemPreview();
      },
      [`POST /v1/registries/${REGISTRY}/items`]: () => {
        throw new DaemonCallError(409, 'changed_since_preview', 'changed');
      },
    });
    await click(q('[data-registry-preview]'));
    await click(q('[data-registry-add]'));
    expect(q('[data-registry-failure]')).not.toBeNull();
    await click(q('[data-registry-preview-again]'));
    expect(previews).toBe(2);
    await view.unmount();
  });

  it('says Sharing is off instead of showing buttons that fail', async () => {
    const { view } = await open({
      'GET /v1/registries': () => {
        throw new DaemonCallError(403, 'grant_device_not_granted', 'no');
      },
    });
    expect(q('[data-sharing-off]')).not.toBeNull();
    expect(q('[data-registry-preview]')).toBeNull();
    await view.unmount();
  });

  it('shows another failure on reading the registries and can try again', async () => {
    let broken = true;
    const { view } = await open({
      'GET /v1/registries': () => {
        if (broken) throw new DaemonCallError(500, 'x', 'boom');
        return { registries: [] };
      },
    });
    expect(q('[data-registry-failure]')).not.toBeNull();
    broken = false;
    await click(q('[data-registry-preview-again]'));
    await settle();
    expect(q('[data-registry-new-name]')).not.toBeNull();
    await view.unmount();
  });

  it('names the first registry, makes it, previews into it and keeps it chosen', async () => {
    let made = false;
    const { fake, view } = await open({
      'GET /v1/registries': () => ({ registries: made ? [ownedRegistry()] : [] }),
      'POST /v1/registries': () => {
        made = true;
        return ownedRegistry();
      },
      [`POST /v1/registries/${REGISTRY}/items/preview`]: () => itemPreview(),
    });
    expect(document.body.textContent).toContain('You have no registry yet.');
    expect(q('[data-registry-preview]')?.hasAttribute('disabled')).toBe(true);
    await typeInto(q('[data-registry-new-name]'), 'Team skills');
    await click(q('[data-registry-preview]'));
    expect(fake.calls.map(call => `${call.method} ${call.path}`)).toContain('POST /v1/registries');
    expect(q('[data-registry-preview-block]')).not.toBeNull();
    expect(q('[data-registry-picker]')).not.toBeNull();
    await view.unmount();
  });

  it('creates a new registry only on Add when an existing one was open to preview against', async () => {
    const second = ownedRegistry({ id: `cat_${'d'.repeat(22)}`, name: 'Fresh' });
    const { fake, view } = await open({
      'GET /v1/registries': list(ownedRegistry()),
      [`POST /v1/registries/${REGISTRY}/items/preview`]: () => itemPreview(),
      'POST /v1/registries': () => second,
      [`POST /v1/registries/${second.id}/items`]: () => published,
    });
    await chooseOption(must(q('[data-registry-picker]'), 'the registry box'), 'A new registry…');
    await settle();
    await typeInto(q('[data-registry-new-name]'), 'Fresh');
    await click(q('[data-registry-preview]'));
    await click(q('[data-registry-add]'));
    expect(fake.calls.some(call => call.path === `/v1/registries/${second.id}/items`)).toBe(true);
    expect(q('[data-registry-landed]')?.textContent).toContain('Saved to Fresh');
    await view.unmount();
  });

  it('publishes an update to an item through the same preview', async () => {
    const { fake, view } = await open(
      {
        'GET /v1/registries': list(ownedRegistry()),
        [`POST /v1/registries/${REGISTRY}/items/preview`]: () => itemPreview({ version: 3 }),
        [`POST /v1/registries/${REGISTRY}/items/${ITEM}/versions`]: () => published,
      },
      { publish: { registryId: REGISTRY, itemId: ITEM } },
    );
    expect(q('[data-registry-picker]')).toBeNull();
    await click(q('[data-registry-preview]'));
    expect(fake.calls.at(-1)?.body).toEqual({ itemId: ITEM });
    await click(q('[data-registry-add]'));
    expect(fake.calls.at(-1)).toMatchObject({ body: { digest: DIGEST } });
    expect(q('[data-registry-landed]')?.textContent).toContain('version 3');
    await view.unmount();
  });

  it('says why a preview failed, and shows nothing to add', async () => {
    const { view } = await open({
      'GET /v1/registries': list(ownedRegistry()),
      [`POST /v1/registries/${REGISTRY}/items/preview`]: () => {
        throw new DaemonCallError(500, 'x', 'boom');
      },
    });
    await click(q('[data-registry-preview]'));
    expect(q('[data-registry-failure]')).not.toBeNull();
    expect(q('[data-registry-preview-block]')).toBeNull();
    expect(q('[data-registry-add]')).toBeNull();
    await view.unmount();
  });

  it('says Sharing is off when the preview is the first thing refused', async () => {
    const { view } = await open({
      'GET /v1/registries': list(ownedRegistry()),
      [`POST /v1/registries/${REGISTRY}/items/preview`]: () => {
        throw new DaemonCallError(403, 'grant_device_not_granted', 'no');
      },
    });
    await click(q('[data-registry-preview]'));
    expect(q('[data-sharing-off]')).not.toBeNull();
    await view.unmount();
  });

  it('previews into the other registry when one is picked', async () => {
    const second = ownedRegistry({ id: `cat_${'e'.repeat(22)}`, name: 'Other' });
    const { fake, view } = await open({
      'GET /v1/registries': list(ownedRegistry(), second),
      [`POST /v1/registries/${second.id}/items/preview`]: () => itemPreview({ registryId: second.id }),
    });
    await chooseOption(must(q('[data-registry-picker]'), 'the registry box'), 'Other · 1 item');
    await settle();
    await click(q('[data-registry-preview]'));
    expect(fake.calls.at(-1)?.path).toBe(`/v1/registries/${second.id}/items/preview`);
    await view.unmount();
  });

  it('says what was saved without a registry name when the registry is not in the list', async () => {
    const { view } = await open(
      {
        'GET /v1/registries': list(),
        [`POST /v1/registries/${REGISTRY}/items/preview`]: () => itemPreview({ version: 3 }),
        [`POST /v1/registries/${REGISTRY}/items/${ITEM}/versions`]: () => published,
      },
      { publish: { registryId: REGISTRY, itemId: ITEM } },
    );
    await click(q('[data-registry-preview]'));
    await click(q('[data-registry-add]'));
    expect(q('[data-registry-landed]')?.textContent).toContain('Saved as version 3.');
    await view.unmount();
  });

  it('keeps Add off, and says why, when nothing is new', async () => {
    const { view } = await open({
      'GET /v1/registries': list(ownedRegistry()),
      [`POST /v1/registries/${REGISTRY}/items/preview`]: () => itemPreview({ sameAsVersion: 3 }),
    });
    await click(q('[data-registry-preview]'));
    expect(q('[data-registry-add-reason]')?.textContent).toContain('same as version 3');
    expect(q('[data-registry-add]')?.hasAttribute('disabled')).toBe(true);
    await view.unmount();
  });

  it('writes a hidden character in a left-out name and reason as its marker', async () => {
    const hidden = String.fromCodePoint(0x202e);
    const { view } = await open({
      'GET /v1/registries': list(ownedRegistry()),
      [`POST /v1/registries/${REGISTRY}/items/preview`]: () =>
        itemPreview({ problems: [{ subject: `a${hidden}b`, reason: `no${hidden}pe` }] }),
    });
    await click(q('[data-registry-preview]'));
    const left = q('[data-registry-problems]');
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

describe('AddToRegistrySheet publishing with versions', () => {
  const target = { publish: { registryId: REGISTRY, itemId: ITEM } };
  const ITEM_PATH = `/v1/registry-items/${ITEM}`;
  const tools = { changes: true, makeCurrent: true };
  const previewRoute = `POST /v1/registries/${REGISTRY}/items/preview`;
  const heads = (change: Record<string, unknown> = {}) => ({
    'GET /v1/registries': list(ownedRegistry()),
    [previewRoute]: () => itemPreview({ version: 4, ...change }),
  });

  it('shows what changes from the current version before confirming', async () => {
    const { view } = await open(heads({ changes: registryChanges() }), { ...target, versionTools: tools });
    await click(q('[data-registry-preview]'));
    expect(q('[data-changes-view]')?.getAttribute('aria-label')).toBe('What changes from the current version');
    expect(q('[data-change-flag="command"]')).not.toBeNull();
    expect(q('[data-changes-new-warnings]')).not.toBeNull();
    await view.unmount();
  });

  it('shows no changes without versions.1, and no changes for a first add', async () => {
    const plain = await open(heads({ changes: registryChanges() }), target);
    await click(q('[data-registry-preview]'));
    expect(q('[data-changes-view]')).toBeNull();
    await plain.view.unmount();
    const first = await open(
      {
        'GET /v1/registries': list(ownedRegistry()),
        [previewRoute]: () => itemPreview({ changes: registryChanges() }),
      },
      { versionTools: tools },
    );
    await click(q('[data-registry-preview]'));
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
          registries: [],
          item: sharedItem(),
        }),
      },
      { ...target, versionTools: tools },
    );
    await click(q('[data-registry-preview]'));
    await settle();
    expect(q('[data-registry-add-reason]')?.textContent).toBe('That is version 1. Make version 1 current instead.');
    expect(q('[data-registry-add]')?.hasAttribute('disabled')).toBe(true);
    await click(q('[data-registry-make-current="1"]'));
    expect(fake.calls.find(call => call.method === 'PUT')?.body).toEqual({ version: 1, from: 3 });
    expect(q('[data-registry-made-current]')?.textContent).toContain('Version 1 is current now.');
    await click(q('[data-registry-done]'));
    await view.unmount();
  });

  it('says it is the same and offers nothing when the same version is already current', async () => {
    const { view } = await open(
      { ...heads({ sameAsVersion: 3 }), [`GET ${ITEM_PATH}`]: () => sharedItem({ current: 3 }) },
      { ...target, versionTools: tools },
    );
    await click(q('[data-registry-preview]'));
    await settle();
    expect(q('[data-registry-add-reason]')?.textContent).toContain('same as version 3');
    expect(q('[data-registry-make-current]')).toBeNull();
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
    await click(q('[data-registry-preview]'));
    await settle();
    expect(q('[data-registry-add-reason]')?.textContent).toContain('same as version 1');
    expect(q('[data-registry-make-current]')).toBeNull();
    await failing.view.unmount();
    const off = await open(heads({ sameAsVersion: 1 }), {
      ...target,
      versionTools: { changes: true, makeCurrent: false },
    });
    await click(q('[data-registry-preview]'));
    expect(q('[data-registry-make-current]')).toBeNull();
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
    await click(q('[data-registry-preview]'));
    await settle();
    await click(q('[data-registry-make-current]'));
    expect(q('[data-registry-failure]')).not.toBeNull();
    expect(q('[data-registry-preview-again]')).not.toBeNull();
    await view.unmount();
  });

  it('warns that it is the content of a retired version, and still lets the owner publish', async () => {
    const { fake, view } = await open(
      {
        ...heads({ sameAsRetiredVersion: 2 }),
        [`POST /v1/registries/${REGISTRY}/items/${ITEM}/versions`]: () => ({ ...published, itemVersion: 4 }),
      },
      { ...target, versionTools: tools },
    );
    await click(q('[data-registry-preview]'));
    expect(q('[data-registry-same-as-retired="2"]')?.textContent).toContain('This is the content of retired version 2');
    expect(q('[data-registry-add]')?.hasAttribute('disabled')).toBe(false);
    await click(q('[data-registry-add]'));
    expect(fake.calls.at(-1)?.path).toBe(`/v1/registries/${REGISTRY}/items/${ITEM}/versions`);
    expect(q('[data-registry-landed]')).not.toBeNull();
    await view.unmount();
    const quiet = await open(heads({ sameAsRetiredVersion: 2 }), target);
    await click(q('[data-registry-preview]'));
    expect(q('[data-registry-same-as-retired]')).toBeNull();
    await quiet.view.unmount();
  });
});
