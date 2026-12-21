import { beforeEach, expect, it } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { RegistrySurface } from '../../../../app/features/registries/registries-surface.tsx';
import { fakeClient } from '../support/registry-client.ts';
import { ownedRegistry } from '../support/registry-views.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { click, settle } from '../support/dom-form.ts';

beforeEach(() => document.body.replaceChildren());
it('offers public sharing on every owner row and stops a public registry without asking for another confirmation', async () => {
  let registry = { ...ownedRegistry(), visibility: 'public' as 'public' | 'members' };
  const fake = fakeClient({
    'GET /v1/registries': () => ({ registries: [registry] }),
    'GET /v1/registry-links': () => ({ links: [] }),
    [`PUT /v1/registries/${registry.id}/visibility`]: body => {
      expect(body).toEqual({ visibility: 'members' });
      registry = { ...registry, visibility: 'members' };
      return registry;
    },
  });
  const view = await mount(
    <RegistrySurface connection={daemonConnection({ daemonId: 'alpha' })} createClient={fake.factory} />,
  );
  await settle();
  expect(document.querySelector('[data-public-chip]')?.textContent).toBe('Public');
  await click(document.querySelector('[data-public-control] button'));
  await settle();
  expect(document.querySelector('[data-public-control]')?.textContent).toContain('Make public…');
  expect(fake.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  await view.unmount();
});

it('keeps the Public chip and stop action on the registry detail view', async () => {
  const registry = { ...ownedRegistry(), visibility: 'public' as const };
  const fake = fakeClient({
    'GET /v1/registries': () => ({ registries: [registry] }),
    'GET /v1/registries?sourceState=1': () => ({ registries: [registry] }),
    'GET /v1/registry-links': () => ({ links: [] }),
  });
  const view = await mount(
    <RegistrySurface connection={daemonConnection({ daemonId: 'alpha' })} createClient={fake.factory} />,
  );
  await settle();
  await click(document.querySelector('[data-registry-open]'));
  await settle();
  expect(document.querySelector('[data-registry-detail] [data-public-chip]')?.textContent).toBe('Public');
  expect(document.querySelector('[data-registry-detail] [data-public-control]')?.textContent).toContain(
    'Stop sharing publicly',
  );
  await view.unmount();
});
