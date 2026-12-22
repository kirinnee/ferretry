import { afterEach, expect, test } from 'bun:test';
import { ensureDom, interact, mount, type Mounted } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { SearchSettings } from '../../app/settings.tsx';
import { SEARCH_PROVIDERS } from '../../contract/index.ts';

ensureDom();
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

/** Every press React holds in state right now, anywhere on the page. */
function pressesInState(root: Element): unknown[] {
  const key = Object.keys(root).find(name => name.startsWith('__reactContainer$')) ?? '';
  const found: unknown[] = [];
  const walk = (fiber: { memoizedState?: unknown; child?: never; sibling?: never } | null | undefined): void => {
    if (fiber == null) return;
    for (
      let hook = fiber.memoizedState as { memoizedState?: { pending?: unknown }; next?: never } | null | undefined;
      hook;
      hook = hook.next
    )
      if (hook.memoizedState?.pending !== undefined) found.push(hook.memoizedState.pending);
    walk(fiber.child);
    walk(fiber.sibling);
  };
  walk((root as unknown as Record<string, never>)[key]);
  return found;
}

test('a replaced key goes to the vault and is in no React state while the page reads again', async () => {
  const sent: unknown[] = [];
  let reads = 0;
  const client = {
    call: async (route: string, init?: { body?: unknown }) => {
      if (route !== 'GET /v1/web-search') return void sent.push([route, init?.body]);
      reads += 1;
      if (reads > 1) return await new Promise(() => undefined);
      return { providers: [{ provider: 'brave' }], dailyCap: 100, usedToday: 0, held: [] };
    },
  } as unknown as PluginClient;
  mounted = await mount(<SearchSettings client={client} />);
  const { container } = mounted;
  const press = async (find: string) => await interact(() => (container.querySelector(find) as HTMLElement).click());
  await press('[aria-label^="Replace the"]');
  const field = container.querySelector('form input') as HTMLInputElement;
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'FAKE-KEY-0123456789abcdef');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press('form button[type="submit"]');
  expect(sent).toEqual([
    ['POST /v1/secrets', { name: SEARCH_PROVIDERS.brave.secretName, value: 'FAKE-KEY-0123456789abcdef' }],
  ]);
  expect(reads).toBe(2);
  expect(pressesInState(container)).toEqual([['key:brave']]);
});
