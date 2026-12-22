import { afterEach, expect, spyOn, test } from 'bun:test';
import type { BackgroundViewProps } from '@ferretry/app';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { DeviceTimeZone } from '../../../app/features/device-time-zone.tsx';

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const undo: (() => void)[] = [];
afterEach(() => {
  for (const back of undo.splice(0)) back();
});

async function page() {
  ensureDom();
  const at = { focused: true, now: 1_000_000, refuse: false };
  const focus = spyOn(document, 'hasFocus').mockImplementation(() => at.focused);
  const now = spyOn(Date, 'now').mockImplementation(() => at.now);
  const sent: { readonly body: unknown; readonly signal: AbortSignal | undefined }[] = [];
  const client = {
    call: async (_route: string, init?: { body?: unknown; signal?: AbortSignal }) => {
      sent.push({ body: init?.body, signal: init?.signal });
      if (at.refuse) throw new Error('the machine is locked');
      return { timeZone: ZONE };
    },
  } as unknown as PluginClient;
  const show = async () => await mount(<DeviceTimeZone {...({ client } as unknown as BackgroundViewProps)} />);
  const use = async (event = 'pointerdown') => await interact(() => void window.dispatchEvent(new window.Event(event)));
  undo.push(
    () => focus.mockRestore(),
    () => now.mockRestore(),
  );
  return { at, sent, show, use };
}

test('a page in use says the device’s time zone once, and again after five minutes', async () => {
  const { at, sent, show, use } = await page();
  const view = await show();
  await use();
  await use('keydown');
  expect(sent.map(({ body }) => body)).toEqual([{ timeZone: ZONE }]);
  at.now += 299_000;
  await use('focus');
  expect(sent).toHaveLength(1);
  at.now += 1_000;
  await use('focus');
  expect(sent).toHaveLength(2);
  await view.unmount();
  at.now += 600_000;
  await use();
  expect(sent).toHaveLength(2);
  expect(sent.every(({ signal }) => signal?.aborted)).toBe(true);
});

test('a page nobody looks at says nothing until it is used, and a refused report is tried at the next use', async () => {
  const { at, sent, show, use } = await page();
  at.focused = false;
  at.refuse = true;
  const view = await show();
  await use();
  expect(sent).toEqual([]);
  at.focused = true;
  await use();
  await use();
  expect(sent).toHaveLength(2);
  await view.unmount();
});
