import { expect, test } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { ProxyWorkerApprovals } from '../../../app/features/proxy-worker-approvals.tsx';
import { editedProxiesText, type ProxiesChange, type ProxiesDocument } from '../../../app/lib/proxies-config.ts';
import { settle, click } from './support.tsx';

const ID = `fy_device_id_${'m'.repeat(22)}`;
const grant = { worker: ID, workerName: 'Mac mini', proxy: 'us1', signIn: { url: 'http://proxy.example:8080' } };
const document = (workers: string[] = []): ProxiesDocument => ({
  status: {
    pool: [{ name: 'us1', url: grant.signIn.url, scheme: 'http', signsIn: false, usable: true }],
    workers: [{ id: ID, name: 'Mac mini' }],
    machine: {
      via: 'off',
      onDown: 'stop',
      scope: ['ferrets'],
      workerApprovals: workers.map(worker => ({ ...grant, worker })),
    },
  },
  text: 'pool:\n  us1:\n    url: http://proxy.example:8080\nmachine:\n  via: off\n',
  etag: 'one',
  waiting: [],
});
test('approval names one device in a held file edit, stays unapproved until confirmation, and removal drops only that device', async () => {
  let change: ProxiesChange | undefined;
  const view = await mount(
    <ProxyWorkerApprovals
      document={document()}
      mayChange
      save={async next => {
        change = next;
        return { kind: 'pending' };
      }}
    />,
  );
  await settle();
  expect(view.container.textContent).toContain('Mac mini');
  expect(view.container.textContent).not.toContain('Phone');
  await click(view.container.querySelector('input[type="radio"]'), 'Choose the us1 sign-in');
  await click(view.container.querySelector('button'), 'Approve worker');
  expect(change).toEqual({ machine: { via: 'off', onDown: 'stop', workerApprovals: [grant] } });
  expect(view.container.textContent).toContain('still not approved');
  expect(
    editedProxiesText(document().text, change as Exclude<ProxiesChange, { readonly removeWorker: string }>),
  ).toContain(ID);
  await view.unmount();
  const remove = await mount(
    <ProxyWorkerApprovals
      document={document([ID])}
      mayChange
      save={async next => {
        change = next;
        return { kind: 'saved' };
      }}
    />,
  );
  await settle();
  await click(remove.container.querySelector('button'), 'Remove approval');
  expect(change).toEqual({ removeWorker: ID });
  await remove.unmount();
});

test('an old approval for a removed worker remains removable, and a failed write has its own sentence', async () => {
  const view = await mount(
    <ProxyWorkerApprovals
      document={{ ...document([ID]), status: { ...document([ID]).status, workers: [] } }}
      mayChange
      save={async () => {
        throw new Error('stale file');
      }}
    />,
  );
  await settle();
  expect(view.container.textContent).toContain('Removed worker');
  await click(view.container.querySelector('button'), 'Remove old approval');
  expect(view.container.textContent).toContain('stale file');
  await view.unmount();
});

test('an empty machine list and a refused change authority never grant consent', async () => {
  const view = await mount(
    <ProxyWorkerApprovals
      document={{ ...document(), status: { ...document().status, workers: [] } }}
      mayChange={false}
      save={async () => {
        throw new Error('must not write');
      }}
    />,
  );
  await settle();
  expect(view.container.textContent).toContain('New workers always start without approval');
  expect(view.container.querySelector('button')).toBeNull();
  await view.unmount();
});
