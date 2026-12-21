import { expect, test } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { ProxyWorkerApprovals } from '../../../app/features/proxy-worker-approvals.tsx';
import type { CallClient, ProxiesDocument } from '../../../app/lib/proxies-config.ts';
import { click } from './support.tsx';

const worker = `fy_device_id_${'a'.repeat(22)}`;
const document = (approved = false): ProxiesDocument => ({
  text: '',
  etag: 'fixture',
  waiting: [],
  status: {
    machine: { via: 'home', onDown: 'stop', scope: ['ferrets'] },
    pool: [{ name: 'home', url: 'http://proxy.test:8080', scheme: 'http', signsIn: true, usable: true }],
    workers: [{ id: worker, name: 'W'.repeat(64), approved: approved ? ['home'] : [] }],
  },
});
for (const approved of [false, true])
  test(`worker consent uses its own route (${approved ? 'remove' : 'approve'}), never a YAML edit`, async () => {
    // Arrange
    const calls: { route: string; init: unknown }[] = [];
    let reloaded = 0;
    const client: CallClient = {
      call: async (route, init) => {
        calls.push({ route, init });
        return {};
      },
    } as CallClient;
    const view = await mount(
      <ProxyWorkerApprovals
        client={client}
        document={document(approved)}
        mayChange
        reload={() => {
          reloaded++;
        }}
      />,
    );
    try {
      // Act
      const button = [...view.container.querySelectorAll('button')].find(
        one => one.textContent === (approved ? 'Remove approval' : 'Approve sign-in'),
      );
      await click(button ?? null, 'the worker consent button');
      // Assert
      expect(view.container.textContent).toContain('W'.repeat(64));
      expect(calls).toEqual([
        {
          route: approved ? 'DELETE /v1/proxies/workers/:worker' : 'POST /v1/proxies/workers/approve',
          init: approved ? { params: { worker } } : { body: { worker, proxy: 'home' } },
        },
      ]);
      expect(reloaded).toBe(1);
    } finally {
      await view.unmount();
    }
  });

test('a refused consent remains not approved and shows the daemon sentence', async () => {
  // Arrange
  const client = {
    call: async () => {
      throw new Error('Confirm this pair with your passkey.');
    },
  } as CallClient;
  const view = await mount(
    <ProxyWorkerApprovals client={client} document={document()} mayChange reload={() => undefined} />,
  );
  try {
    // Act
    await click(
      [...view.container.querySelectorAll('button')].find(one => one.textContent === 'Approve sign-in') ?? null,
      'approve',
    );
    // Assert
    expect(view.container.textContent).toContain('Not approved for home');
    expect(view.container.textContent).toContain('Confirm this pair with your passkey.');
  } finally {
    await view.unmount();
  }
});

test('missing or damaged approval storage is explained alongside the still-visible machine settings', async () => {
  // Arrange
  const input = document();
  input.status.approvalProblem = 'Worker approvals could not be opened. No proxy sign-in is approved.';
  const view = await mount(
    <ProxyWorkerApprovals
      client={{ call: async () => ({}) } as CallClient}
      document={input}
      mayChange
      reload={() => {}}
    />,
  );
  try {
    // Act + assert
    expect(view.container.querySelector('[role="status"]')?.textContent).toContain('could not be opened');
    expect(view.container.textContent).toContain('Not approved for home');
  } finally {
    await view.unmount();
  }
});
