import { beforeEach, describe, expect, it } from 'bun:test';
import { PublisherPulls } from '../../../../app/features/shared/publisher-pulls.tsx';
import type { InstallMachine } from '../../../../app/features/shared/shared-item-sheet.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { installRecord } from '../support/registry-views.ts';
import { click, settle } from '../support/dom-form.ts';
import { mount } from '@ferretry/app/testing';

beforeEach(() => {
  document.body.replaceChildren();
});

const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const text = (): string => document.body.textContent ?? '';

const PUBLISHER = `fy_daemon_${'q'.repeat(43)}`;
const laptop: InstallMachine = { connection: daemonConnection({ daemonId: 'alpha' }), name: 'Laptop' };
const box: InstallMachine = { connection: daemonConnection({ daemonId: 'beta' }), name: 'Box' };
const removed = (name: string) => ({
  installId: 'cin_x',
  provenance: installRecord('skill', name).provenance,
  destination: 'runtime box, profile default',
});

interface Setup {
  readonly installs?: readonly { machine: InstallMachine; name: string }[];
  readonly machines?: readonly InstallMachine[];
  readonly handlers?: Parameters<typeof fakeClient>[0];
}

async function show({ installs = [], machines = [laptop], handlers = {} }: Setup = {}) {
  const fake = fakeClient({ 'GET /v1/registry-pulls': () => ({ blocked: [] }), ...handlers });
  let changed = 0;
  const view = await mount(
    <PublisherPulls
      publisherId={PUBLISHER}
      publisherName="kirin-box"
      label="Studio"
      machines={machines}
      installHost={{ createClient: fake.factory }}
      installs={installs.map(({ machine, name }, index) => ({
        machine,
        install: { ...installRecord('skill', name), installId: `cin_${String(index).padStart(22, 'a')}` },
      }))}
      onChanged={() => {
        changed += 1;
      }}
    />,
  );
  await settle();
  return { fake, view, changed: () => changed };
}

describe('Remove everything from it', () => {
  it('has nothing to remove when nothing is installed, and says so', async () => {
    const { view } = await show();
    expect(q('[data-publisher-remove-all]')).toBeNull();
    expect(q('[data-publisher-nothing]')?.textContent).toBe('You have nothing installed from this publisher.');
    await view.unmount();
  });

  it('lists everything, removes it together after one confirm, and names what it left', async () => {
    const { fake, view, changed } = await show({
      installs: [
        { machine: laptop, name: 'pdf-tools' },
        { machine: box, name: 'notes' },
      ],
      machines: [laptop, box],
      handlers: {
        'DELETE /v1/registry-installs/runtime/cin_aaaaaaaaaaaaaaaaaaaaa0': () => ({
          ...removed('pdf-tools'),
          notes: ['SKILL.md was edited, so it was left.'],
        }),
        'DELETE /v1/registry-installs/runtime/cin_aaaaaaaaaaaaaaaaaaaaa1': () => removed('notes'),
      },
    });
    await click(q('[data-publisher-remove-all]'));
    expect(q('[data-publisher-remove-all-confirm]')?.getAttribute('aria-label')).toBe('Remove 2 items from Studio?');
    expect(all('[data-publisher-remove-all-item]').map(node => node.textContent)).toEqual([
      'pdf-tools · Skill on Laptop',
      'notes · Skill on Box',
    ]);
    expect(fake.calls.filter(call => call.method === 'DELETE')).toHaveLength(0);
    await click(q('[data-publisher-remove-all-yes]'));
    await settle();
    expect(fake.calls.filter(call => call.method === 'DELETE').map(call => call.path)).toEqual([
      '/v1/registry-installs/runtime/cin_aaaaaaaaaaaaaaaaaaaaa0',
      '/v1/registry-installs/runtime/cin_aaaaaaaaaaaaaaaaaaaaa1',
    ]);
    expect(q('[data-publisher-remove-all-done]')?.textContent).toContain('Removed 2 items from Studio.');
    expect(q('[data-publisher-remove-all-done]')?.textContent).toContain(
      'pdf-tools · Skill on Laptop: SKILL.md was edited, so it was left.',
    );
    expect(changed()).toBe(1);
    await view.unmount();
  });

  it('keeps everything when the person says keep', async () => {
    const { fake, view } = await show({ installs: [{ machine: laptop, name: 'pdf-tools' }] });
    await click(q('[data-publisher-remove-all]'));
    expect(text()).toContain('Remove 1 item from Studio?');
    expect(text()).toContain('pdf-tools · Skill on this machine');
    await click(q('[data-publisher-remove-all-no]'));
    expect(q('[data-publisher-remove-all-confirm]')).toBeNull();
    expect(fake.calls.filter(call => call.method === 'DELETE')).toHaveLength(0);
    await view.unmount();
  });

  it('says which one did not go and goes on with the rest', async () => {
    const { view } = await show({
      installs: [
        { machine: laptop, name: 'pdf-tools' },
        { machine: laptop, name: 'notes' },
      ],
      handlers: {
        'DELETE /v1/registry-installs/runtime/cin_aaaaaaaaaaaaaaaaaaaaa0': () => {
          throw new Error('offline');
        },
        'DELETE /v1/registry-installs/runtime/cin_aaaaaaaaaaaaaaaaaaaaa1': () => removed('notes'),
      },
    });
    await click(q('[data-publisher-remove-all]'));
    await click(q('[data-publisher-remove-all-yes]'));
    await settle();
    const done = q('[data-publisher-remove-all-done]')?.textContent ?? '';
    expect(done).toContain('Removed 1 item from Studio.');
    expect(done).toContain('pdf-tools · Skill on this machine:');
    await view.unmount();
  });
});

describe('Block this publisher', () => {
  it('is not offered with no machine to block it on', async () => {
    const { view } = await show({ machines: [] });
    expect(q('[data-publisher-block]')).toBeNull();
    await view.unmount();
  });

  it('blocks on every machine, says where, and offers to unblock', async () => {
    const blocked = [{ publisher: PUBLISHER, name: 'kirin-box', at: '2026-12-21T10:00:00.000Z' }];
    let isBlocked = false;
    const { fake, view } = await show({
      machines: [laptop],
      handlers: {
        'GET /v1/registry-pulls': () => ({ blocked: isBlocked ? blocked : [] }),
        'POST /v1/registry-pulls/blocked': () => {
          isBlocked = true;
          return { blocked, changed: 1 };
        },
        [`DELETE /v1/registry-pulls/blocked/${encodeURIComponent(PUBLISHER)}`]: () => {
          isBlocked = false;
          return { blocked: [], changed: 0 };
        },
      },
    });
    expect(q('[data-publisher-block-toggle]')?.textContent).toContain('Block this publisher');
    expect(q('[data-publisher-blocked]')).toBeNull();
    await click(q('[data-publisher-block-toggle]'));
    await settle();
    expect(fake.calls.find(call => call.method === 'POST')?.body).toEqual({ publisher: PUBLISHER, name: 'kirin-box' });
    expect(q('[data-publisher-blocked]')?.textContent).toBe('Plugins from Studio are blocked on this machine.');
    expect(q('[data-publisher-block-toggle]')?.textContent).toContain('Unblock this publisher');
    await click(q('[data-publisher-block-toggle]'));
    await settle();
    expect(q('[data-publisher-blocked]')).toBeNull();
    expect(q('[data-publisher-block-toggle]')?.textContent).toContain('Block this publisher');
    await view.unmount();
  });

  it('says why a block did not go through', async () => {
    const { view } = await show({
      handlers: {
        'POST /v1/registry-pulls/blocked': () => {
          throw new Error('The machine is offline.');
        },
      },
    });
    await click(q('[data-publisher-block-toggle]'));
    await settle();
    expect(q('[data-registry-failure]')).not.toBeNull();
    expect(q('[data-publisher-blocked]')).toBeNull();
    await view.unmount();
  });

  it('reads a machine that cannot be reached as not blocked', async () => {
    const { view } = await show({
      handlers: {
        'GET /v1/registry-pulls': () => {
          throw new Error('offline');
        },
      },
    });
    expect(q('[data-publisher-block-toggle]')?.textContent).toContain('Block this publisher');
    await view.unmount();
  });
});
