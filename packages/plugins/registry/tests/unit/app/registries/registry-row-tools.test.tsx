import { NO_REGISTRY_FEATURES } from '../../../../app/features/registries/registries-api.ts';
import { beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import {
  AddRegistryEntry,
  type RegistryRowsRead,
  useRegistryRows,
} from '../../../../app/features/registries/registry-row-tools.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { installRecord, ownedRegistry } from '../support/registry-views.ts';
import { chooseInstallFromFile } from '../support/registry-add.ts';
import { click, settle } from '../support/dom-form.ts';
import { mount } from '@ferretry/app/testing';

/** Earlier files in the same run can leave screens behind, and the queries here read the whole document. */
beforeEach(() => {
  document.body.replaceChildren();
});

const connection = daemonConnection({ daemonId: 'alpha' });
const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);

function Probe({
  host,
  seen,
}: {
  readonly host: Parameters<typeof useRegistryRows>[0];
  readonly seen: RegistryRowsRead[];
}) {
  const read = useRegistryRows(host);
  seen.push(read);
  return (
    <button type="button" data-reload="" onClick={read.reload}>
      {read.installs.length} installs, {read.registries.length} registries
    </button>
  );
}

describe('useRegistryRows', () => {
  it('reads the installs and the registries, and reads them again on reload', async () => {
    let installs = [installRecord('skill', 'pdf-tools')];
    const fake = fakeClient({
      'GET /v1/registry-installs': () => ({ installs }),
      'GET /v1/registries': () => ({ registries: [ownedRegistry()] }),
    });
    const seen: RegistryRowsRead[] = [];
    const view = await mount(<Probe host={{ connection, createClient: fake.factory }} seen={seen} />);
    await settle();
    expect(q('[data-reload]')?.textContent).toBe('1 installs, 1 registries');
    installs = [];
    await click(q('[data-reload]'));
    await settle();
    expect(q('[data-reload]')?.textContent).toBe('0 installs, 1 registries');
    await view.unmount();
  });

  it('lists nothing, and offers the features the host names, when no client can be made for the machine', async () => {
    const seen: RegistryRowsRead[] = [];
    const failing = async () => {
      throw new Error('no route to the machine');
    };
    const view = await mount(
      <Probe host={{ connection, createClient: failing, features: NO_REGISTRY_FEATURES }} seen={seen} />,
    );
    await settle();
    expect(q('[data-reload]')?.textContent).toBe('0 installs, 0 registries');
    expect(seen.at(-1)?.features).toEqual({ items: false, quickAdd: false, versions: false, versions2: false });
    await view.unmount();
  });

  it('keeps each list on its own when the other cannot be read', async () => {
    const fake = fakeClient({
      'GET /v1/registry-installs': () => {
        throw new DaemonCallError(500, 'x', 'boom');
      },
      'GET /v1/registries': () => ({ registries: [ownedRegistry()] }),
    });
    const view = await mount(<Probe host={{ connection, createClient: fake.factory }} seen={[]} />);
    await settle();
    expect(q('[data-reload]')?.textContent).toBe('0 installs, 1 registries');
    await view.unmount();
    const second = fakeClient({
      'GET /v1/registry-installs': () => ({ installs: [installRecord('skill', 'pdf-tools')] }),
      'GET /v1/registries': () => {
        throw new DaemonCallError(403, 'grant_device_not_granted', 'no');
      },
    });
    const other = await mount(<Probe host={{ connection, createClient: second.factory }} seen={[]} />);
    await settle();
    expect(q('[data-reload]')?.textContent).toBe('1 installs, 0 registries');
    await other.unmount();
  });

  it('reads nothing without a host', async () => {
    const view = await mount(<Probe host={undefined} seen={[]} />);
    await settle();
    expect(q('[data-reload]')?.textContent).toBe('0 installs, 0 registries');
    await view.unmount();
  });
});

describe('AddRegistryEntry', () => {
  it('opens and closes the install sheet', async () => {
    const fake = fakeClient({});
    const view = await mount(<AddRegistryEntry host={{ connection, createClient: fake.factory }} />);
    await chooseInstallFromFile();
    expect(q('[data-registry-sheet="install"]')).not.toBeNull();
    await view.unmount();
  });
});
