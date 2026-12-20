import { NO_REGISTRY_FEATURES } from '../../../../app/features/registries/registries-api.ts';
import { beforeEach, describe, expect, it } from 'bun:test';
import { OwnedRegistrySchema } from '../../../../contract/wire/index.ts';
import { DaemonCallError } from '@ferretry/app';
import { RegistryItemRow, type RegistryItemRowProps } from '../../../../app/features/registries/registry-item-row.tsx';
import { type RegistryRowsHost, useRegistryRows } from '../../../../app/features/registries/registry-row-tools.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { memberView } from '../support/registry-sharing.ts';
import {
  REGISTRY,
  DIGEST,
  INSTALL_ID,
  ITEM,
  installRecord,
  itemPreview,
  ownedRegistry,
} from '../support/registry-views.ts';
import { healthOf } from '../support/health.ts';
import { byText, click, settle } from '../support/dom-form.ts';
import { mount } from '@ferretry/app/testing';
import { deferred } from '../support/shared-screens.ts';

/** Earlier files in the same run can leave screens behind, and the queries here read the whole document. */
beforeEach(() => {
  document.body.replaceChildren();
});

const connection = daemonConnection({ daemonId: 'alpha' });
const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const SKILL = '/home/k/.claude/skills/pdf-tools/SKILL.md';
const source = { kind: 'skill', skill: SKILL } as const;
const scope = { label: 'User', title: 'A skill of yours', tone: 'muted' } as const;

type RowOverrides = Partial<Omit<RegistryItemRowProps, 'host' | 'read'>>;

function Row({ host, overrides }: { readonly host: RegistryRowsHost | undefined; readonly overrides?: RowOverrides }) {
  const read = useRegistryRows(host);
  return (
    <RegistryItemRow
      {...(host === undefined ? {} : { host, read })}
      kind="skill"
      itemName="pdf-tools"
      label="/pdf-tools"
      source={source}
      scope={scope}
      {...overrides}
    />
  );
}

const baseHandlers = (
  registries: ReturnType<typeof ownedRegistry>[],
  installs = [] as ReturnType<typeof installRecord>[],
) => ({
  'GET /v1/registry-installs': () => ({ installs }),
  'GET /v1/registries': () => ({ registries }),
  'GET /v1/registry-members': () => ({ members: [memberView()] }),
});

async function show(handlers: Parameters<typeof fakeClient>[0], overrides?: RowOverrides) {
  const fake = fakeClient(handlers);
  const view = await mount(
    <Row host={{ connection, createClient: fake.factory, features: NO_REGISTRY_FEATURES }} overrides={overrides} />,
  );
  await settle();
  return { fake, view };
}

const tap = async (selector: string) => {
  await click(q(selector));
  await settle();
};
const pickMenu = async (label: string) => {
  await tap('[data-row-more]');
  await click(byText(document, '[role="menuitem"]', label));
  await settle();
};
const menu = (): (string | null)[] => [...document.querySelectorAll('[role="menuitem"]')].map(node => node.textContent);

describe('RegistryItemRow rendering', () => {
  it('is the plain compact row without a host: name, scope, description and note, no buttons', async () => {
    const view = await mount(
      <Row
        host={undefined}
        overrides={{ description: 'Split and merge PDFs', note: 'Overridden by a Project skill', dimmed: true }}
      />,
    );
    expect(q('[data-row-scope]')?.textContent).toBe('User');
    expect(q('[data-row-scope]')?.getAttribute('title')).toBe('A skill of yours');
    expect(q('[data-row-description]')?.getAttribute('title')).toBe('Split and merge PDFs');
    expect(q('[data-row-note]')?.textContent).toContain('Overridden');
    expect(q('[data-row-use]')).toBeNull();
    expect(q('[data-row-controls]')).toBeNull();
    expect(q('[data-row-version]')).toBeNull();
    await view.unmount();
  });

  it('shows only the ⋯ with an Open item when there is no host but something to open', async () => {
    let opened = 0;
    const view = await mount(
      <Row host={undefined} overrides={{ onOpen: () => (opened += 1), openLabel: 'Show detail' }} />,
    );
    expect(q('[data-row-share]')).toBeNull();
    expect(q('[data-row-add]')).toBeNull();
    await tap('[data-row-more]');
    expect(q('[data-row-more]')?.getAttribute('aria-expanded')).toBe('true');
    await click(byText(document, '[role="menuitem"]', 'Show detail'));
    expect(opened).toBe(1);
    await view.unmount();
  });

  it('makes the name a button that uses the item, labelled for a screen reader', async () => {
    let used = 0;
    const view = await mount(<Row host={undefined} overrides={{ onUse: () => (used += 1) }} />);
    expect(q('[data-row-use]')?.getAttribute('aria-label')).toBe('Use /pdf-tools in chat');
    await click(q('[data-row-use]'));
    expect(used).toBe(1);
    await view.unmount();
  });

  it('an own skill in no registry has no Share or Add on the row, and Publish in a registry… in the ⋯', async () => {
    const { view } = await show(baseHandlers([]));
    expect(q('[data-row-share]')).toBeNull();
    expect(q('[data-row-add]')).toBeNull();
    expect(q('[data-row-more]')?.className).toContain('min-h-[44px]');
    expect(q('[data-row-version]')).toBeNull();
    expect(q('[data-row-from]')).toBeNull();
    await tap('[data-row-more]');
    expect(menu()).toEqual(['Publish in a registry…', 'Share…']);
    await view.unmount();
  });

  it('a skill in a registry carries its version and Publish in another registry…', async () => {
    const { view } = await show(baseHandlers([ownedRegistry()]));
    expect(q('[data-row-version]')?.textContent).toBe('v2');
    await tap('[data-row-more]');
    expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('More for /pdf-tools');
    expect(menu()).toEqual(['Publish in another registry…', 'Share…']);
    await view.unmount();
  });

  it('an installed skill says where it came from and offers only Uninstall', async () => {
    const { view } = await show(baseHandlers([], [installRecord('skill', 'pdf-tools')]));
    expect(q('[data-row-from]')?.textContent).toMatch(/^from kirin-box · v\d+$/);
    expect(q('[data-row-from]')?.getAttribute('title')).toContain('From Team skills (kirin-box)');
    expect(q('[data-row-version]')).toBeNull();
    expect(q('[data-row-share]')).toBeNull();
    expect(q('[data-registry-sheet]')).toBeNull();
    await tap('[data-row-more]');
    expect(menu()).toEqual(['Uninstall']);
    await view.unmount();
  });

  it('never offers to publish what someone else’s registry installed, even when a registry here holds it', async () => {
    const { view } = await show(baseHandlers([ownedRegistry()], [installRecord('skill', 'pdf-tools')]));
    await tap('[data-row-more]');
    expect(menu()).toEqual(['Uninstall']);
    await view.unmount();
  });

  it('offers Share in the menu while versions stay in Sharing › My registries', async () => {
    const { view } = await show({
      ...baseHandlers([ownedRegistry()]),
      'GET /v1/health': () =>
        healthOf('1.0.0', ['registries.items.1', 'registries.versions.1', 'registries.versions.2']),
    });
    await tap('[data-row-more]');
    expect(menu().join(' ')).not.toMatch(/Versions/u);
    expect(menu()).toContain('Share…');
    await click(byText(document, '[role="menuitem"]', 'Share…'));
    expect(q('[data-share-send-copy]')).not.toBeNull();
    expect(q('[data-share-invite-registry]')).not.toBeNull();
    await view.unmount();
  });

  it('a server row matches its registries by server id and shows the content under the line', async () => {
    const withMcp = ownedRegistry(
      {},
      { kind: 'mcp', name: 'github', source: { kind: 'mcp', id: 'srv-1', name: 'github' } },
    );
    const fake = fakeClient(baseHandlers([withMcp]));
    const host = { connection, createClient: fake.factory };
    function McpRow() {
      const read = useRegistryRows(host);
      return (
        <RegistryItemRow
          host={host}
          read={read}
          kind="mcp"
          itemName="github"
          label="github"
          source={{ kind: 'mcp', mcp: 'srv-1' }}
          scope={scope}
        >
          <p data-under="">Connected</p>
        </RegistryItemRow>
      );
    }
    const view = await mount(<McpRow />);
    await settle();
    expect(q('[data-registry-item-kind="mcp"] [data-row-version]')?.textContent).toBe('v2');
    expect(q('[data-under]')?.textContent).toBe('Connected');
    await view.unmount();
  });
});

describe('RegistryItemRow Publish', () => {
  it('Publish in a registry… opens the add sheet, ends with Done, and reads the lists again when it saves', async () => {
    let registries = [] as ReturnType<typeof ownedRegistry>[];
    const { fake, view } = await show({
      ...baseHandlers([]),
      'GET /v1/registries': () => ({ registries }),
      [`POST /v1/registries/${REGISTRY}/items/preview`]: () => itemPreview(),
      [`POST /v1/registries/${REGISTRY}/items`]: () => {
        registries = [ownedRegistry()];
        return { itemId: ITEM, kind: 'skill', name: 'pdf-tools', itemVersion: 3, digest: DIGEST };
      },
    });
    registries = [ownedRegistry({ items: [] })];
    await pickMenu('Publish in a registry…');
    expect(q('[data-registry-sheet="add"]')).not.toBeNull();
    await tap('[data-registry-preview]');
    await tap('[data-registry-add]');
    expect(q('[data-registry-landed]')).not.toBeNull();
    expect(q('[data-registry-done]')?.textContent).toBe('Done');
    expect(fake.calls.filter(call => call.path === '/v1/registry-installs').length).toBeGreaterThan(1);
    await tap('[data-registry-done]');
    expect(q('[data-registry-sheet="add"]')).toBeNull();
    expect(q('[data-row-version]')?.textContent).toBe('v2');
    await view.unmount();
  });

  it('Publish in another registry… from the ⋯ opens the same sheet', async () => {
    const { view } = await show(baseHandlers([ownedRegistry()]));
    await pickMenu('Publish in another registry…');
    expect(q('[data-registry-sheet="add"]')).not.toBeNull();
    await view.unmount();
  });
});

describe('RegistryItemRow Uninstall', () => {
  const withInstall = (extra: Record<string, () => unknown> = {}) => ({
    ...baseHandlers([], [installRecord('skill', 'pdf-tools')]),
    ...extra,
  });

  it('shows the removal warning returned by the installer', async () => {
    const note = 'The server was removed. Runtimes is off, so a profile may still name it.';
    const install = installRecord('mcp', 'example');
    const { view } = await show(
      {
        ...baseHandlers([], [install]),
        [`DELETE /v1/registry-installs/${install.target.scope}/${INSTALL_ID}`]: () => ({
          installId: INSTALL_ID,
          provenance: install.provenance,
          destination: install.destination,
          notes: [note],
        }),
      },
      { kind: 'mcp', itemName: 'example', label: 'example' },
    );
    await pickMenu('Uninstall');
    await tap('[data-registry-remove-yes]');
    expect(document.body.textContent).toContain(note);
    await view.unmount();
  });

  it('asks first, can keep it, and uninstalls it then reads the lists again', async () => {
    let installs = [installRecord('skill', 'pdf-tools')];
    const { fake, view } = await show({
      ...baseHandlers([]),
      'GET /v1/registry-installs': () => ({ installs }),
      [`DELETE /v1/registry-installs/runtime/${INSTALL_ID}`]: () => {
        installs = [];
        return { installId: INSTALL_ID, removed: true };
      },
    });
    await pickMenu('Uninstall');
    expect(q('[data-registry-remove-confirm]')?.textContent).toContain(
      'Uninstall pdf-tools from runtime box, profile default?',
    );
    expect(q('[data-registry-remove-yes]')?.textContent).toBe('Uninstall it');
    await tap('[data-registry-remove-no]');
    expect(q('[data-registry-remove-confirm]')).toBeNull();
    await pickMenu('Uninstall');
    await tap('[data-registry-remove-yes]');
    expect(fake.calls.some(call => call.method === 'DELETE')).toBe(true);
    expect(q('[data-registry-remove-confirm]')).toBeNull();
    expect(q('[data-row-from]')).toBeNull();
    await tap('[data-row-more]');
    expect(menu()).toEqual(['Publish in a registry…', 'Share…']);
    await view.unmount();
  });

  it('says why an uninstall was refused and keeps the row', async () => {
    const { view } = await show(
      withInstall({
        [`DELETE /v1/registry-installs/runtime/${INSTALL_ID}`]: () => {
          throw new DaemonCallError(409, 'registry_install_conflict', 'edited');
        },
      }),
    );
    await pickMenu('Uninstall');
    await tap('[data-registry-remove-yes]');
    expect(q('[data-registry-failure]')?.textContent).toContain('Nothing was changed');
    expect(q('[data-row-from]')).not.toBeNull();
    await tap('[data-registry-remove-no]');
    await view.unmount();
  });

  it('shows a spinner while it uninstalls, sends once on a double press, and stops on a refusal', async () => {
    const reply = deferred<unknown>();
    reply.promise.catch(() => undefined);
    const { fake, view } = await show(
      withInstall({ [`DELETE /v1/registry-installs/runtime/${INSTALL_ID}`]: () => reply.promise }),
    );
    await pickMenu('Uninstall');
    await click(q('[data-registry-remove-yes]'));
    await click(q('[data-registry-remove-yes]'));
    expect(q('[data-registry-remove-yes]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('[data-registry-remove-yes]')?.textContent).toContain('Uninstalling…');
    expect(fake.calls.filter(call => call.method === 'DELETE')).toHaveLength(1);
    reply.reject(new DaemonCallError(409, 'registry_install_conflict', 'edited'));
    await settle();
    expect(q('[data-registry-remove-yes]')?.getAttribute('aria-busy')).toBeNull();
    expect(q('[data-registry-remove-yes]')?.textContent).toBe('Uninstall it');
    expect(q('[data-registry-failure]')?.textContent).toContain('Nothing was changed');
    await view.unmount();
  });

  it('names the registry on each Uninstall when the item was installed from several', async () => {
    const second = { ...installRecord('skill', 'pdf-tools'), installId: `cin_${'j'.repeat(22)}` as const };
    const { view } = await show(baseHandlers([], [installRecord('skill', 'pdf-tools'), second]));
    await tap('[data-row-more]');
    expect(menu()).toEqual(['Uninstall (from Team skills)', 'Uninstall (from Team skills)']);
    await view.unmount();
  });

  it('lists Open first and puts Uninstall after a separator', async () => {
    const { view } = await show(withInstall(), { onOpen: () => undefined });
    await tap('[data-row-more]');
    expect(menu()).toEqual(['Open SKILL.md', 'Uninstall']);
    expect(q('[data-menu-separator]')).not.toBeNull();
    await view.unmount();
  });
});

describe('RegistryItemRow without a readable registry list', () => {
  it('still offers Publish in a registry… when the lists cannot be read', async () => {
    const { view } = await show({
      'GET /v1/registry-installs': () => {
        throw new DaemonCallError(500, 'x', 'boom');
      },
      'GET /v1/registries': () => {
        throw new DaemonCallError(500, 'x', 'boom');
      },
    });
    await tap('[data-row-more]');
    expect(menu()).toEqual(['Publish in a registry…', 'Share…']);
    await view.unmount();
  });

  it('a withdrawn item no longer counts as published', async () => {
    const withdrawn = OwnedRegistrySchema.parse({
      ...ownedRegistry(),
      items: ownedRegistry({}, { withdrawnAt: '2026-10-31T09:30:00.000Z' }).items,
    });
    const { view } = await show(baseHandlers([withdrawn]));
    expect(q('[data-row-version]')).toBeNull();
    await view.unmount();
  });
});
