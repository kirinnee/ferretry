import '@ferretry/app/testing';
import { afterEach, expect, test } from 'bun:test';
import { type Mounted, mount, noteClientDaemon, RouterProvider, runAsync, settleUntil } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { createLimitsFootPanel, notHeldBackLine } from '../../../../../app/features/home/limits-foot.tsx';

const DAEMON = `fy_daemon_${'A'.repeat(43)}`;
const view = (over: Record<string, unknown> = {}) =>
  ({ switchedOn: true, enforcement: 'cgroups', file: 'limits.yaml', lines: ['x'], warnings: [], ...over }) as never;
const UNHELD = view({
  enforcement: 'none',
  notHeldBack: { because: 'the user’s systemd manager does not answer', todo: 'Sign in.' },
});

const shown: Mounted[] = [];
afterEach(async () => {
  for (const each of shown.splice(0)) await each.unmount();
});

async function draw(limits: () => Promise<never>): Promise<Mounted> {
  const client = {} as PluginClient;
  noteClientDaemon(client, DAEMON);
  const Panel = createLimitsFootPanel(client, { limits } as never);
  const mounted = await mount(
    <RouterProvider>
      <Panel {...({} as PanelProps)} />
    </RouterProvider>,
  );
  shown.push(mounted);
  return mounted;
}

test('the line is there only when limits are on and cannot be kept', () => {
  expect(notHeldBackLine(UNHELD)).toBe(
    'Ferrets are not held back on this computer: the user’s systemd manager does not answer',
  );
  expect(notHeldBackLine(view())).toBeUndefined();
  expect(notHeldBackLine(undefined)).toBeUndefined();
});

test('it warns on the first page and leads to the page that says what to do', async () => {
  const { container } = await draw(async () => UNHELD);
  await settleUntil(() => container.querySelector('a.fy-quiet') !== null, 'the line', runAsync);
  const line = container.querySelector('a.fy-quiet');
  expect(line?.getAttribute('data-tone')).toBe('warn');
  expect(line?.textContent).toContain('Ferrets are not held back on this computer');
  expect(line?.getAttribute('href')).toContain('limits');
});

test('nothing is drawn while limits work, and nothing when this device may not read them', async () => {
  let asked = 0;
  for (const answer of [
    async () => view(),
    async () => {
      throw new Error('refused');
    },
  ]) {
    const { container } = await draw(async () => {
      asked += 1;
      return (await answer()) as never;
    });
    await runAsync(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector('a')).toBeNull();
  }
  expect(asked).toBe(2);
});
