import { beforeEach, expect, it } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { PublicRegistryPage } from '../../../../app/features/public/public-page.tsx';
import { PUBLIC_UNAVAILABLE } from '../../../../app/features/public/public-registry.ts';
import { click, settle } from '../support/dom-form.ts';
import { newIdentity, signedFile, skillItem } from '../support/registry-files.ts';

beforeEach(() => document.body.replaceChildren());
it('shows store rows and follows only on a tap; install opens the ordinary review sheet', async () => {
  const identity = await newIdentity();
  const item = skillItem(identity.daemonId);
  const file = await signedFile(identity, [item]);
  const manifest = { ...file.signedManifest.manifest, visibility: 'public' as const };
  const seed = {
    daemonUrl: 'https://publisher.example.test',
    daemonId: identity.daemonId,
    registryId: item.registryId,
  };
  const fragment = `#v1;url=${encodeURIComponent(seed.daemonUrl)};fp=${seed.daemonId};registry=${seed.registryId}`;
  const viewValue = {
    name: manifest.name,
    registryId: item.registryId,
    revision: 1,
    manifest,
    signed: file.signedManifest,
  };
  let follows = 0;
  let opens = 0;
  const view = await mount(
    <PublicRegistryPage
      fragment={fragment}
      registries={{
        browse: async () => ({ kind: 'ok', value: viewValue }),
        list: async () => [],
        follow: async () => {
          follows += 1;
        },
        openItem: async () => {
          opens += 1;
          return {
            kind: 'ok',
            value: { item, entry: manifest.items[0]!, opened: { file, manifest, verifiedAt: '2026-12-21T16:00:00Z' } },
          };
        },
      }}
      machines={[]}
    />,
  );
  await settle();
  expect(document.body.textContent).toContain('pdf-tools');
  expect(follows).toBe(0);
  await click(document.querySelector('[data-public-follow]'));
  await settle();
  expect(follows).toBe(1);
  expect(document.body.textContent).toContain('Following');
  await click(document.querySelector('[data-public-item]'));
  await settle();
  expect(opens).toBe(1);
  expect(document.querySelector('[data-registry-sheet="shared-item"]')).not.toBeNull();
  await view.unmount();
});

it('says the same thing for private and missing registries, with a retry', async () => {
  const fragment = `#v1;url=https%3A%2F%2Fpublisher.example.test;fp=fy_daemon_${'a'.repeat(43)};registry=example`;
  const view = await mount(
    <PublicRegistryPage
      fragment={fragment}
      registries={{
        browse: async () => ({ kind: 'failed', problem: { kind: 'gone', sentence: PUBLIC_UNAVAILABLE } }),
        list: async () => [],
        follow: async () => {},
        openItem: async () => {
          throw new Error('not opened');
        },
      }}
      machines={[]}
    />,
  );
  await settle();
  expect(document.body.textContent).toContain(PUBLIC_UNAVAILABLE);
  expect(document.querySelector('[data-public-follow]')).toBeNull();
  expect(document.querySelector('[data-public-again]')).not.toBeNull();
  await view.unmount();
});

it('keeps a follow visible when removing it fails and says why', async () => {
  const { PublicSubscriptions } = await import('../../../../app/features/public/public-page.tsx');
  const { sharedItemFixture } = await import('../support/shared-screens.ts');
  const fixture = await sharedItemFixture();
  const sub = {
    kind: 'guest' as const,
    daemonId: fixture.identity.daemonId,
    daemonUrl: 'https://publisher.example.test',
    registryId: fixture.view.registryId,
    ownLabel: 'Public skills',
    followedAt: '2026-12-21T16:00:00Z',
  };
  const view = await mount(
    <PublicSubscriptions
      registries={{
        list: async () => [sub],
        browse: async () => ({ kind: 'ok', value: fixture.view }),
        follow: async () => {},
        openItem: async () => ({
          kind: 'ok',
          value: { item: fixture.skill, opened: fixture.opened, entry: fixture.entries[0]! },
        }),
        forget: async () => {
          throw new Error('browser storage is unavailable');
        },
      }}
      machines={[]}
    />,
  );
  await settle();
  const button = [...document.querySelectorAll('button')].find(button => button.textContent === 'Stop following');
  await click(button ?? null);
  await settle();
  expect(document.body.textContent).toContain('This registry could not be removed. Try again.');
  expect(document.querySelector('[data-public-store]')).not.toBeNull();
  await view.unmount();
});

it('does not contact a publisher for a malformed public link', async () => {
  let reads = 0;
  const view = await mount(
    <PublicRegistryPage
      fragment=""
      registries={{
        list: async () => [],
        browse: async () => {
          reads++;
          throw new Error('must not read');
        },
        follow: async () => {},
        openItem: async () => {
          throw new Error('must not open');
        },
      }}
      machines={[]}
    />,
  );
  await settle();
  expect(reads).toBe(0);
  expect(document.body.textContent).toContain(PUBLIC_UNAVAILABLE);
  await view.unmount();
});

it('retries a thrown publisher read and shows an empty registry even when local storage is unavailable', async () => {
  const { sharedItemFixture } = await import('../support/shared-screens.ts');
  const fixture = await sharedItemFixture();
  const fragment = `#v1;url=https%3A%2F%2Fpublisher.example.test;fp=${fixture.identity.daemonId};registry=${fixture.view.registryId}`;
  let reads = 0;
  const view = await mount(
    <PublicRegistryPage
      fragment={fragment}
      registries={{
        list: async () => {
          throw new Error('storage unavailable');
        },
        follow: async () => {},
        browse: async () => {
          if (++reads === 1) throw new Error('offline');
          return { kind: 'ok', value: { ...fixture.view, manifest: { ...fixture.view.manifest!, items: [] } } };
        },
        openItem: async () => {
          throw new Error('no items');
        },
      }}
      machines={[]}
    />,
  );
  await settle();
  await click(document.querySelector('[data-public-again]'));
  await settle();
  expect(document.body.textContent).toContain('There are no items here yet.');
  await view.unmount();
});

it('reports failed Follow and failed item reads, then closes an ordinary item review', async () => {
  const { sharedItemFixture } = await import('../support/shared-screens.ts');
  const fixture = await sharedItemFixture();
  const fragment = `#v1;url=https%3A%2F%2Fpublisher.example.test;fp=${fixture.identity.daemonId};registry=${fixture.view.registryId}`;
  let opens = 0;
  const view = await mount(
    <PublicRegistryPage
      fragment={fragment}
      registries={{
        list: async () => [],
        browse: async () => ({ kind: 'ok', value: fixture.view }),
        follow: async () => {
          throw new Error('storage unavailable');
        },
        openItem: async () => {
          opens++;
          if (opens === 1) return { kind: 'failed', problem: { kind: 'gone', sentence: PUBLIC_UNAVAILABLE } };
          if (opens === 2) throw new Error('offline');
          return { kind: 'ok', value: { item: fixture.skill, entry: fixture.entries[0]!, opened: fixture.opened } };
        },
      }}
      machines={[]}
    />,
  );
  await settle();
  await click(document.querySelector('[data-public-follow]'));
  await settle();
  expect(document.body.textContent).toContain('This registry could not be followed. Try again.');
  for (let attempt = 0; attempt < 2; attempt++) {
    await click(document.querySelector('[data-public-item]'));
    await settle();
    expect(document.body.textContent).toContain(PUBLIC_UNAVAILABLE);
  }
  await click(document.querySelector('[data-public-item]'));
  await settle();
  await click(document.querySelector('[aria-label="Close pdf-tools"]'));
  await settle();
  expect(document.querySelector('[data-registry-sheet="shared-item"]')).toBeNull();
  await view.unmount();
});

it('removes only the selected public follow after the browser saves the change', async () => {
  const { PublicSubscriptions } = await import('../../../../app/features/public/public-page.tsx');
  const { sharedItemFixture } = await import('../support/shared-screens.ts');
  const fixture = await sharedItemFixture();
  const sub = {
    kind: 'guest' as const,
    daemonId: fixture.identity.daemonId,
    daemonUrl: 'https://publisher.example.test',
    registryId: fixture.view.registryId,
    ownLabel: 'Public skills',
    followedAt: '2026-12-21T16:00:00Z',
  };
  let removed = 0;
  const view = await mount(
    <PublicSubscriptions
      registries={{
        list: async () => [sub],
        browse: async () => ({ kind: 'ok', value: fixture.view }),
        follow: async () => {},
        openItem: async () => {
          throw new Error('not opened');
        },
        forget: async () => {
          removed++;
        },
      }}
      machines={[]}
    />,
  );
  await settle();
  const button = [...document.querySelectorAll('button')].find(button => button.textContent === 'Stop following');
  await click(button ?? null);
  await settle();
  expect(removed).toBe(1);
  expect(document.querySelector('[data-public-store]')).toBeNull();
  await view.unmount();
});
