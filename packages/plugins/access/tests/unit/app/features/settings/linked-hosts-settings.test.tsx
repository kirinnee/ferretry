import { describe, expect, it } from 'bun:test';
import type { HostsView } from '@ferretry/core-gate/contract';
import type { ReactTestInstance } from 'react-test-renderer';
import { LinkedHostsSection, linkedHostSummary } from '../../../../../app/features/settings/linked-hosts-settings.tsx';
import '../../../../support/app/dom.ts';
import { render, runAsync } from '../../../../support/app/react.ts';

const PAIRED = '2026-12-19T08:00:00.000Z';
const hosts = (...list: HostsView['hosts']): HostsView => ({ hosts: list });
const box = { id: 'host-1', name: 'build box', pairedAt: PAIRED, local: false } as HostsView['hosts'][number];

/** A client that answers the two host routes from `view`, and records every call. */
function fakeClient(view: () => HostsView | Error) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      request: async (path: string, _schema: unknown, init?: { method?: string }) => {
        calls.push(`${init?.method ?? 'GET'} ${path}`);
        if (init?.method === 'DELETE') return { revoked: path.split('/').pop() };
        const answer = view();
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  };
}

const marked = (root: ReactTestInstance, mark: string): ReactTestInstance[] =>
  root.findAll(node => typeof node.type === 'string' && node.props[mark] !== undefined);
const text = (root: ReactTestInstance): string =>
  JSON.stringify(
    root
      .findAll(node => typeof node.type === 'string')
      .flatMap(node => node.children.filter(c => typeof c === 'string')),
  );

async function mount(client: ReturnType<typeof fakeClient>['client']) {
  let renderer!: ReturnType<typeof render>;
  await runAsync(async () => {
    renderer = render(<LinkedHostsSection client={client as never} />);
  });
  await runAsync(async () => undefined);
  return renderer;
}

describe('the linked hosts section of Settings › Devices', () => {
  it('says so plainly when no host is linked, and how one gets linked', async () => {
    // Arrange
    const { client } = fakeClient(() => hosts());

    // Act
    const renderer = await mount(client);

    // Assert
    expect(text(renderer.root)).toContain('No Tail hosts are linked');
    expect(text(renderer.root)).toContain('pair --host');
  });

  it('shows one row per host with its name, when it was paired and that it has not linked yet', async () => {
    // Arrange
    const { client } = fakeClient(() =>
      hosts(box, { ...box, id: 'host-2', name: 'this machine', local: true, lastLinkedAt: PAIRED } as never),
    );

    // Act
    const renderer = await mount(client);

    // Assert
    expect(marked(renderer.root, 'data-linked-host')).toHaveLength(2);
    expect(text(renderer.root)).toContain('build box');
    expect(text(renderer.root)).toContain('not linked yet');
    expect(text(renderer.root)).toContain('last linked');
    expect(text(renderer.root)).toContain('2 linked hosts');
    expect(text(renderer.root)).not.toContain('MCow');
  });

  it('asks before revoking, says what revoking does, and a revoke reads the list again', async () => {
    // Arrange
    let list = hosts(box);
    const { client, calls } = fakeClient(() => list);
    const renderer = await mount(client);

    // Act
    await runAsync(async () => marked(renderer.root, 'data-linked-host-revoke')[0]?.props.onClick());
    const asked = marked(renderer.root, 'data-linked-host-confirming').length;
    list = hosts();
    await runAsync(async () => marked(renderer.root, 'data-linked-host-confirm')[0]?.props.onClick());
    await runAsync(async () => undefined);

    // Assert
    expect(asked).toBe(1);
    expect(text(renderer.root)).toContain('No Tail hosts are linked');
    expect(calls).toEqual(['GET /v1/hosts', 'DELETE /v1/hosts/host-1', 'GET /v1/hosts']);
  });

  it('can be cancelled without calling the daemon', async () => {
    // Arrange
    const { client, calls } = fakeClient(() => hosts(box));
    const renderer = await mount(client);

    // Act
    await runAsync(async () => marked(renderer.root, 'data-linked-host-revoke')[0]?.props.onClick());
    await runAsync(async () => marked(renderer.root, 'data-linked-host-cancel')[0]?.props.onClick());

    // Assert
    expect(marked(renderer.root, 'data-linked-host-confirming')).toHaveLength(0);
    expect(calls).toEqual(['GET /v1/hosts']);
  });

  it('a list that could not be read is a stated reason, never "no hosts are linked"', async () => {
    // Arrange
    const { client } = fakeClient(() => new Error('the daemon did not answer'));

    // Act
    const renderer = await mount(client);

    // Assert
    expect(marked(renderer.root, 'data-linked-hosts-failure')).toHaveLength(1);
    expect(text(renderer.root)).not.toContain('No Tail hosts are linked');
  });

  it('says an unreadable time is unknown rather than hiding it', () => {
    // Arrange + Act
    const summary = linkedHostSummary({ ...box, pairedAt: 'not a time' as never, lastLinkedAt: 'nope' as never });

    // Assert
    expect(summary).toBe('Paired an unknown time · last linked an unknown time');
  });
});
