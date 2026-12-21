import { beforeEach, expect, it } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { PublicRegistrySheet } from '../../../../app/features/public/public-sheet.tsx';
import { fakeClient } from '../support/registry-client.ts';
import { ownedRegistry } from '../support/registry-views.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { click, settle } from '../support/dom-form.ts';

beforeEach(() => document.body.replaceChildren());
it('explains public sharing before the passkey and displays only the returned link and local QR', async () => {
  const registry = ownedRegistry();
  const link = `https://app.example.test/registry#v1;url=https%3A%2F%2Fpublisher.example.test;fp=fy_daemon_${'a'.repeat(43)};registry=${registry.id}`;
  const fake = fakeClient({
    [`PUT /v1/registries/${registry.id}/visibility`]: () => ({ ...registry, visibility: 'public' }),
    [`GET /v1/registries/${registry.id}/public-link`]: () => ({
      link,
      notice: 'The relay sees when someone opens this link.',
    }),
  });
  const copied: string[] = [];
  const view = await mount(
    <PublicRegistrySheet
      registry={registry}
      connection={daemonConnection({ daemonId: 'alpha' })}
      createClient={fake.factory}
      onClose={() => {}}
      copyText={async text => {
        copied.push(text);
      }}
    />,
  );
  expect(document.body.textContent).toContain(
    'Anyone with this link can read and install this registry. No code, no sign-in.',
  );
  expect(document.body.textContent).toContain('Code plugins are never offered here.');
  expect(document.body.textContent).toContain('Copies already taken stay.');
  expect(fake.calls).toHaveLength(0);
  await click(document.querySelector('[data-public-confirm]'));
  await settle();
  expect(fake.calls.map(call => `${call.method} ${call.path}`)).toEqual([
    `PUT /v1/registries/${registry.id}/visibility`,
    `GET /v1/registries/${registry.id}/public-link`,
  ]);
  expect(document.querySelector('[data-public-link]')?.textContent).toBe(link);
  expect(document.querySelector('[data-public-qr] svg')).not.toBeNull();
  expect(document.body.textContent).toContain('The relay sees when someone opens this link.');
  await click(document.querySelector('[data-public-copy]'));
  await settle();
  expect(copied).toEqual([link]);
  await view.unmount();
});

it('keeps a failed publish in the sheet and never offers a link', async () => {
  const registry = ownedRegistry();
  const fake = fakeClient({
    [`PUT /v1/registries/${registry.id}/visibility`]: () => {
      throw new Error('Use your passkey to make this registry public.');
    },
  });
  const view = await mount(
    <PublicRegistrySheet
      registry={registry}
      connection={daemonConnection({ daemonId: 'alpha' })}
      createClient={fake.factory}
      onClose={() => {}}
    />,
  );
  await click(document.querySelector('[data-public-confirm]'));
  await settle();
  expect(document.body.textContent).toContain('Use your passkey');
  expect(document.querySelector('[data-public-link]')).toBeNull();
  await view.unmount();
});

it('does not publish again if reading the link fails, and reports clipboard failure', async () => {
  const registry = ownedRegistry();
  let reads = 0;
  const fake = fakeClient({
    [`PUT /v1/registries/${registry.id}/visibility`]: () => ({ ...registry, visibility: 'public' }),
    [`GET /v1/registries/${registry.id}/public-link`]: () => {
      if (++reads === 1) throw new Error('This machine is not reachable.');
      return { link: 'https://app.example.test/registry#v1', notice: 'The relay passes sealed messages.' };
    },
  });
  const view = await mount(
    <PublicRegistrySheet
      registry={registry}
      connection={daemonConnection({ daemonId: 'alpha' })}
      createClient={fake.factory}
      onClose={() => {}}
      copyText={async () => {
        throw new Error('clipboard unavailable');
      }}
    />,
  );
  await click(document.querySelector('[data-public-confirm]'));
  await settle();
  expect(document.body.textContent).toContain('not reachable');
  await click(document.querySelector('[data-public-confirm]'));
  await settle();
  expect(fake.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  await click(document.querySelector('[data-public-copy]'));
  await settle();
  expect(document.body.textContent).toContain('The link could not be copied.');
  await view.unmount();
});
