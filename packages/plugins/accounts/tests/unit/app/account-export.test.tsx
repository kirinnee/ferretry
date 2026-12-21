import { afterEach, expect, spyOn, test } from 'bun:test';
import { AccountExportSheet } from '../../../app/features/accounts/account-export.tsx';
import { list } from '../../support/app/accounts-fixtures.ts';
import { fakeClient } from '../../support/app/fake-client.ts';
import { interact, mount, must } from '../../support/app/dom.ts';

const button = (text: string) =>
  must(
    [...document.querySelectorAll('button')].find(each => each.textContent?.includes(text)),
    text,
  );
const checks = () => [...document.querySelectorAll<HTMLInputElement>('[data-account-export] input[type="checkbox"]')];
const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

function downloads() {
  const blobs: Blob[] = [],
    revoked: string[] = [];
  const create = Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
    revoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: (blob: Blob) => {
      blobs.push(blob);
      return 'blob:synthetic-export';
    },
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: (url: string) => revoked.push(url) });
  const click = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  restores.push(() => {
    click.mockRestore();
    if (create === undefined) Reflect.deleteProperty(URL, 'createObjectURL');
    else Object.defineProperty(URL, 'createObjectURL', create);
    if (revoke === undefined) Reflect.deleteProperty(URL, 'revokeObjectURL');
    else Object.defineProperty(URL, 'revokeObjectURL', revoke);
  });
  return { blobs, revoked, click };
}

test('seed/recovery ticks start off; the summary lists the selected fields and only a press downloads CSV', async () => {
  const files = downloads();
  const { client, calls } = fakeClient(() => 'name,password\r\nGitHub,synthetic-private-password\r\n');
  const mounted = await mount(<AccountExportSheet accounts={list().accounts} client={client} />);
  await interact(() => button('Export accounts').click());
  expect(checks().every(check => !check.checked)).toBe(true);
  expect(button('Confirm with passkey').disabled).toBe(true);
  expect(calls).toHaveLength(0);
  await interact(() => checks()[0]?.click());
  const summary = must(document.querySelector('[aria-label="Export summary"]'), 'summary');
  expect(summary.textContent).toContain('GitHub');
  expect(summary.textContent).toContain('password');
  expect(summary.textContent).toContain('2FA seeds excluded. Recovery codes excluded.');
  await interact(() => checks()[4]?.click());
  expect(summary.textContent).toContain('2FA seed: Authenticator app');
  expect(calls).toHaveLength(0);
  await interact(() => button('Confirm with passkey').click());
  expect(calls[0]?.body).toEqual({ accounts: ['GITHUB'], seeds: true, recoveryCodes: false });
  expect(files.blobs).toHaveLength(1);
  expect(await files.blobs[0]?.text()).toContain('synthetic-private-password');
  expect(files.click).toHaveBeenCalledTimes(1);
  expect(document.body.innerHTML).not.toContain('synthetic-private-password');
  await mounted.unmount();
  expect(files.revoked).toContain('blob:synthetic-export');
});

test('closing while waiting for the passkey prevents a late answer from downloading', async () => {
  const files = downloads();
  let deliver: (value: string) => void = () => {};
  const pending = new Promise<string>(resolve => {
    deliver = resolve;
  });
  const { client } = fakeClient(() => pending);
  const mounted = await mount(<AccountExportSheet accounts={list().accounts} client={client} />);
  await interact(() => button('Export accounts').click());
  await interact(() => checks()[0]?.click());
  await interact(() => button('Confirm with passkey').click());
  await interact(() => must(document.querySelector<HTMLButtonElement>('[aria-label="Cancel"]'), 'cancel').click());
  await interact(() => deliver('late,private,csv'));
  expect(files.blobs).toHaveLength(0);
  expect(files.click).not.toHaveBeenCalled();
  await mounted.unmount();
});

test('a refused export exposes no response value and can be retried on a new press', async () => {
  const files = downloads();
  const { client, calls } = fakeClient(() => {
    throw new Error('sensitive response must never echo');
  });
  const mounted = await mount(<AccountExportSheet accounts={list().accounts} client={client} />);
  await interact(() => button('Export accounts').click());
  await interact(() => checks()[0]?.click());
  await interact(() => button('Confirm with passkey').click());
  expect(document.body.textContent).toContain('Nothing was exported.');
  expect(document.body.textContent).not.toContain('sensitive response');
  expect(files.blobs).toHaveLength(0);
  await interact(() => button('Confirm with passkey').click());
  expect(calls).toHaveLength(2);
  await mounted.unmount();
});
