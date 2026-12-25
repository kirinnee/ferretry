import { expect, test } from 'bun:test';
import { SETTINGS_UNREAD_REF, SettingsUnreadNotice } from '../../daemon/lib/settings-unread-notice.ts';

function notices(options: { readonly failing?: () => boolean } = {}) {
  const raised: { readonly ref: string; readonly request: unknown }[] = [];
  const resolved: string[] = [];
  const port = {
    raiseOrUpdate: async (ref: string, request: unknown) => {
      if (options.failing?.() === true) throw new Error('store unavailable');
      raised.push({ ref, request });
    },
    resolve: async (ref: string) => {
      if (options.failing?.() === true) throw new Error('store unavailable');
      resolved.push(ref);
    },
  };
  return { raised, resolved, notice: new SettingsUnreadNotice(port as never) };
}

test('one quiet notice says the settings cannot be read, once per episode, and clears when the file reads again', async () => {
  const { raised, resolved, notice } = notices();

  await notice.sync(true);
  expect(raised).toHaveLength(0);
  await notice.sync(true);
  await notice.sync(true);
  expect(raised).toHaveLength(1);
  expect(raised[0]).toMatchObject({
    ref: SETTINGS_UNREAD_REF,
    request: { title: 'Warden cannot read its settings', notice: true },
  });
  await notice.sync(false);
  await notice.sync(false);
  expect(resolved).toEqual([SETTINGS_UNREAD_REF]);
  await notice.sync(true);
  expect(raised).toHaveLength(1);
  await notice.sync(true);
  expect(raised).toHaveLength(2);
});

test('a file that cannot be read for one look only is never said', async () => {
  const { raised, notice } = notices();

  await notice.sync(true);
  await notice.sync(false);
  await notice.sync(true);
  await notice.sync(false);

  expect(raised).toHaveLength(0);
});

test('a refused notice write or clear is tried again instead of being marked as delivered', async () => {
  let fail = true;
  const { raised, resolved, notice } = notices({ failing: () => fail });

  await notice.sync(true);
  await expect(notice.sync(true)).rejects.toThrow('store unavailable');
  fail = false;
  await notice.sync(true);
  expect(raised).toHaveLength(1);
  fail = true;
  await expect(notice.sync(false)).rejects.toThrow('store unavailable');
  fail = false;
  await notice.sync(false);
  expect(resolved).toEqual([SETTINGS_UNREAD_REF]);
});
