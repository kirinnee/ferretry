import { beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { RegistrySurface } from '../../../../app/features/registries/registries-surface.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { REGISTRY, ownedRegistry } from '../support/registry-views.ts';
import { byText, click, settle } from '../support/dom-form.ts';
import { healthOf } from '../support/health.ts';
import { mount } from '@ferretry/app/testing';

beforeEach(() => {
  document.body.replaceChildren();
});

const connection = daemonConnection({ daemonId: 'alpha' });
const SECOND = `cat_${'d'.repeat(22)}` as const;
const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const others = ownedRegistry({ id: SECOND, name: 'Other' });

async function open(options: { features: string[]; list?: Record<string, unknown>; patch?: () => unknown }) {
  let defaultId: string = REGISTRY;
  const list = () => ({ registries: [ownedRegistry(), others], defaultRegistryId: defaultId, ...options.list });
  const fake = fakeClient({
    'GET /v1/registries': list,
    'GET /v1/registries?sourceState=1': list,
    'GET /v1/health': () => healthOf('1.0.0', options.features),
    [`PATCH /v1/registries/${SECOND}`]:
      options.patch ??
      (() => {
        defaultId = SECOND;
        return ownedRegistry({ id: SECOND, name: 'Other', role: 'default' });
      }),
  });
  const view = await mount(<RegistrySurface connection={connection} createClient={fake.factory} />);
  await settle();
  return { fake, view };
}

const openRegistry = async (name: string): Promise<void> => {
  await click(q(`[data-registry-open="${name}"]`));
  await settle();
};

describe('the default registry in My registries', () => {
  it('marks only the default, in the list and in its own page', async () => {
    const { view } = await open({ features: ['registries.items.1'] });
    expect(q(`[data-registry-open="Team skills"] [data-registry-default]`)?.textContent).toBe('default');
    expect(q(`[data-registry-open="Other"] [data-registry-default]`)).toBeNull();
    await openRegistry('Team skills');
    expect(q('[data-registry-detail] [data-registry-default]')).not.toBeNull();
    expect(q('[data-registry-more-menu]')).toBeNull();
    await view.unmount();
  });

  it('makes another registry the default from its ⋯ and says so', async () => {
    const { fake, view } = await open({ features: ['registries.items.1'] });
    await openRegistry('Other');
    expect(q('[data-registry-more-menu]')?.getAttribute('aria-label')).toBe('More for Other');
    await click(q('[data-registry-more-menu]'));
    await click(byText(document, '[role="menuitem"]', 'Make default'));
    await settle();
    expect(fake.calls.find(call => call.method === 'PATCH')?.body).toEqual({ role: 'default' });
    expect(q('[data-registry-detail]')?.textContent).toContain('Other is now the default registry.');
    expect(q('[data-registry-detail] [data-registry-default]')).not.toBeNull();
    expect(q('[data-registry-more-menu]')).toBeNull();
    await view.unmount();
  });

  it('says why it could not', async () => {
    const { view } = await open({
      features: ['registries.items.1'],
      patch: () => {
        throw new DaemonCallError(409, 'items_full', 'no');
      },
    });
    await openRegistry('Other');
    await click(q('[data-registry-more-menu]'));
    await click(byText(document, '[role="menuitem"]', 'Make default'));
    await settle();
    expect(q('[data-registry-detail]')?.textContent).toContain('shared items');
    expect(q('[data-registry-detail]')?.textContent).not.toContain('is now the default');
    await view.unmount();
  });

  it('marks a registry by its role when the list names no id', async () => {
    const { view } = await open({
      features: ['registries.items.1'],
      list: { defaultRegistryId: undefined, registries: [ownedRegistry({ role: 'default' }), others] },
    });
    expect(q(`[data-registry-open="Team skills"] [data-registry-default]`)).not.toBeNull();
    await view.unmount();
  });
});
