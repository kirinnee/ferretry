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
      publisherName="studio-box"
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

describe('the scope of a publisher-wide action', () => {
  it('says it covers only the paired machines, naming each', async () => {
    const { view } = await show({ machines: [laptop, box] });
    expect(q('[data-publisher-scope]')?.textContent).toBe(
      'This covers only the machines this browser is paired with: Laptop and Box.',
    );
    expect(q('[data-publisher-unchecked]')).toBeNull();
    await view.unmount();
  });

  it('names each machine it could not check, so nobody thinks it covered them', async () => {
    const fake = fakeClient({ 'GET /v1/registry-pulls': () => ({ blocked: [] }) });
    const view = await mount(
      <PublisherPulls
        publisherId={PUBLISHER}
        publisherName="studio-box"
        label="Studio"
        machines={[laptop, box]}
        installHost={{ createClient: fake.factory }}
        installs={[]}
        unchecked={[box]}
        onChanged={() => undefined}
      />,
    );
    await settle();
    expect(q('[data-publisher-unchecked]')?.textContent).toBe(
      'Could not check Box, so what it holds is not listed here.',
    );
    await view.unmount();
  });
});

describe('Block this publisher', () => {
  it('goes on past a machine that fails, says what happened on each, and finishes without undoing the rest', async () => {
    const blocked = [{ publisher: PUBLISHER, name: 'studio-box', at: '2026-12-21T10:00:00.000Z' }];
    const heldOn = new Set<string>();
    let boxDown = true;
    const clients = new Map<string, ReturnType<typeof fakeClient>>();
    for (const machine of [laptop, box]) {
      const id = machine.connection.daemonId;
      clients.set(
        id,
        fakeClient({
          'GET /v1/registry-pulls': () => ({ blocked: heldOn.has(id) ? blocked : [] }),
          'POST /v1/registry-pulls/blocked': () => {
            if (id === 'beta' && boxDown) throw new Error('Box did not answer.');
            heldOn.add(id);
            return { blocked, changed: 1 };
          },
          [`DELETE /v1/registry-pulls/blocked/${encodeURIComponent(PUBLISHER)}`]: () => {
            heldOn.delete(id);
            return { blocked: [], changed: 0 };
          },
        }),
      );
    }
    const view = await mount(
      <PublisherPulls
        publisherId={PUBLISHER}
        publisherName="studio-box"
        label="Studio"
        machines={[laptop, box]}
        installHost={{ createClient: async connection => clients.get(connection.daemonId)!.client }}
        installs={[]}
        onChanged={() => undefined}
      />,
    );
    await settle();
    await click(q('[data-publisher-block-toggle]'));
    await settle();
    const lines = q('[data-publisher-block-outcomes]')?.textContent ?? '';
    expect(lines).toContain('Blocked on Laptop.');
    expect(lines).toContain('Could not block on Box:');
    expect(q('[data-publisher-blocked]')?.textContent).toBe('Plugins from Studio are blocked on Laptop.');
    expect(q('[data-publisher-block-toggle]')?.textContent).toContain('Finish blocking');
    expect(q('[data-publisher-unblock]')).not.toBeNull();
    boxDown = false;
    await click(q('[data-publisher-block-toggle]'));
    await settle();
    // Only the machine that was missing is asked again: the one that took the block is left as it was.
    expect(clients.get('alpha')!.calls.filter(call => call.method === 'POST')).toHaveLength(1);
    expect(clients.get('beta')!.calls.filter(call => call.method === 'POST')).toHaveLength(2);
    expect(q('[data-publisher-block-toggle]')).toBeNull();
    expect(q('[data-publisher-blocked]')?.textContent).toBe('Plugins from Studio are blocked on Laptop and Box.');
    await view.unmount();
  });

  it('shows a machine that answered with plugins it could not stop as not fully blocked, and keeps it a Finish blocking target', async () => {
    const blocked = [{ publisher: PUBLISHER, name: 'studio-box', at: '2026-12-21T10:00:00.000Z' }];
    let boxIncomplete = 2;
    const held = new Set<string>();
    const clients = new Map<string, ReturnType<typeof fakeClient>>();
    for (const machine of [laptop, box]) {
      const id = machine.connection.daemonId;
      clients.set(
        id,
        fakeClient({
          // Both hold the policy entry after the first block, so only the answer says Box is not done.
          'GET /v1/registry-pulls': () => ({ blocked: held.has(id) ? blocked : [] }),
          'POST /v1/registry-pulls/blocked': () => {
            held.add(id);
            return { blocked, changed: 1, incomplete: id === 'beta' ? boxIncomplete : 0 };
          },
        }),
      );
    }
    const view = await mount(
      <PublisherPulls
        publisherId={PUBLISHER}
        publisherName="studio-box"
        label="Studio"
        machines={[laptop, box]}
        installHost={{ createClient: async connection => clients.get(connection.daemonId)!.client }}
        installs={[]}
        onChanged={() => undefined}
      />,
    );
    await settle();
    await click(q('[data-publisher-block-toggle]'));
    await settle();
    expect(q('[data-publisher-block-outcomes]')?.textContent).toBe('Blocked on Laptop.');
    expect(q('[data-publisher-block-incomplete]')?.textContent).toContain('Not fully blocked on Box');
    expect(q('[data-publisher-blocked]')?.textContent).toBe('Plugins from Studio are blocked on Laptop.');
    expect(q('[data-publisher-block-toggle]')?.textContent).toContain('Finish blocking');
    boxIncomplete = 0;
    await click(q('[data-publisher-block-toggle]'));
    await settle();
    // Only the machine that did not finish is asked again.
    expect(clients.get('alpha')!.calls.filter(call => call.method === 'POST')).toHaveLength(1);
    expect(clients.get('beta')!.calls.filter(call => call.method === 'POST')).toHaveLength(2);
    expect(q('[data-publisher-block-incomplete]')).toBeNull();
    expect(q('[data-publisher-block-toggle]')).toBeNull();
    expect(q('[data-publisher-blocked]')?.textContent).toBe('Plugins from Studio are blocked on Laptop and Box.');
    await view.unmount();
  });

  it('restores a machine’s unfinished parking after a reload, from the machine’s own record of this publisher', async () => {
    const blocked = [{ publisher: PUBLISHER, name: 'studio-box', at: '2026-12-21T10:00:00.000Z', incomplete: 3 }];
    const { view } = await show({ handlers: { 'GET /v1/registry-pulls': () => ({ blocked }) } });
    expect(q('[data-publisher-block-incomplete]')?.textContent).toContain('Not fully blocked on Laptop: 3 plugins');
    expect(q('[data-publisher-block-toggle]')?.textContent).toContain('Finish blocking');
    expect(q('[data-publisher-blocked]')).toBeNull();
    await view.unmount();
  });

  it('keeps the warning and Finish blocking when the retry fails, even though the policy read succeeds', async () => {
    const blocked = [{ publisher: PUBLISHER, name: 'studio-box', at: '2026-12-21T10:00:00.000Z' }];
    let held = false;
    let retryUp = false;
    const { view } = await show({
      handlers: {
        // The machine's list carries no count here, as after a retry that never reached it.
        'GET /v1/registry-pulls': () => ({ blocked: held ? blocked : [] }),
        'POST /v1/registry-pulls/blocked': () => {
          if (held && !retryUp) throw new Error('Laptop did not answer.');
          held = true;
          return { blocked, changed: 1, incomplete: retryUp ? 0 : 2 };
        },
      },
    });
    await click(q('[data-publisher-block-toggle]'));
    await settle();
    expect(q('[data-publisher-block-incomplete]')).not.toBeNull();
    await click(q('[data-publisher-block-toggle]'));
    await settle();
    expect(q('[data-publisher-block-incomplete]')?.textContent).toContain('Not fully blocked on Laptop: 2 plugins');
    expect(q('[data-publisher-block-toggle]')?.textContent).toContain('Finish blocking');
    retryUp = true;
    await click(q('[data-publisher-block-toggle]'));
    await settle();
    expect(q('[data-publisher-block-incomplete]')).toBeNull();
    expect(q('[data-publisher-block-toggle]')).toBeNull();
    expect(q('[data-publisher-blocked]')?.textContent).toBe('Plugins from Studio are blocked on this machine.');
    await view.unmount();
  });

  it('says an unblock that could not let every plugin go, as a warning on that machine', async () => {
    const blocked = [{ publisher: PUBLISHER, name: 'studio-box', at: '2026-12-21T10:00:00.000Z' }];
    let isBlocked = true;
    const { view } = await show({
      handlers: {
        'GET /v1/registry-pulls': () => ({ blocked: isBlocked ? blocked : [] }),
        [`DELETE /v1/registry-pulls/blocked/${encodeURIComponent(PUBLISHER)}`]: () => {
          isBlocked = false;
          return { blocked: [], changed: 0, incomplete: 1 };
        },
      },
    });
    await click(q('[data-publisher-unblock]'));
    await settle();
    expect(q('[data-publisher-block-outcomes]')?.textContent).toBe(
      'Unblocked on Laptop, but 1 plugin could not be let go. It tries again when the machine starts.',
    );
    await view.unmount();
  });

  it('is not offered with no machine to block it on', async () => {
    const { view } = await show({ machines: [] });
    expect(q('[data-publisher-block]')).toBeNull();
    await view.unmount();
  });

  it('blocks on every machine, says where, and offers to unblock', async () => {
    const blocked = [{ publisher: PUBLISHER, name: 'studio-box', at: '2026-12-21T10:00:00.000Z' }];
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
    expect(fake.calls.find(call => call.method === 'POST')?.body).toEqual({ publisher: PUBLISHER, name: 'studio-box' });
    expect(q('[data-publisher-blocked]')?.textContent).toBe('Plugins from Studio are blocked on this machine.');
    expect(q('[data-publisher-block-toggle]')).toBeNull();
    expect(q('[data-publisher-unblock]')?.textContent).toContain('Unblock this publisher');
    expect(q('[data-publisher-block-outcomes]')?.textContent).toBe('Blocked on Laptop.');
    await click(q('[data-publisher-unblock]'));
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

  it('reads a machine that cannot be reached as not blocked, and says so', async () => {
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
