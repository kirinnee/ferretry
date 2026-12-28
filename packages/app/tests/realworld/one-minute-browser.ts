import type { Page } from 'playwright-core';

/**
 * Reach the mounted app's own client, without another device, session or bearer. React's root is read only to find the
 * App prop; no component, transport, gate or ceremony is replaced. This diagnostic seam lives entirely in the test.
 */
export async function startPageCall(page: Page, daemon: string, plugin: string, route: string, init: unknown = {}) {
  await page.evaluate(
    ({ daemon, plugin, route, init }) => {
      interface Fiber {
        child?: Fiber;
        sibling?: Fiber;
        memoizedProps?: { runtime?: Runtime };
      }
      interface Runtime {
        passkeyClient(id: string, plugin: string): { call(route: string, init: unknown): Promise<unknown> } | undefined;
      }
      const host = document.getElementById('root') as unknown as Record<string, unknown>;
      const rootKey = Object.keys(host).find(key => key.startsWith('__reactContainer$'));
      if (rootKey === undefined) throw new Error('the mounted React root was not found');
      const container = host[rootKey] as Fiber & { stateNode?: { current?: Fiber } };
      const todo: Fiber[] = [container.stateNode?.current ?? container];
      let runtime: Runtime | undefined;
      for (let visited = 0; todo.length > 0 && visited < 20_000; visited += 1) {
        const fiber = todo.pop();
        if (fiber == null) continue;
        if (fiber.memoizedProps?.runtime !== undefined) {
          runtime = fiber.memoizedProps.runtime;
          break;
        }
        if (fiber.child !== undefined) todo.push(fiber.child);
        if (fiber.sibling !== undefined) todo.push(fiber.sibling);
      }
      const client = runtime?.passkeyClient(daemon, plugin);
      if (client === undefined) throw new Error('the app has no client for this package');
      const state = window as unknown as { minuteWalk: { done: boolean; value?: unknown; error?: string } };
      const pending: { done: boolean; value?: unknown; error?: string } = { done: false };
      state.minuteWalk = pending;
      void client.call(route, init).then(
        value => {
          pending.value = value;
          pending.done = true;
        },
        (error: unknown) => {
          const reason = error as { status?: number; code?: string; message?: string };
          // No response body: pairing replies contain a code; file replies may contain machine paths.
          pending.error = `${reason.status ?? ''} ${reason.code ?? ''} ${reason.message ?? 'call failed'}`;
          pending.done = true;
        },
      );
    },
    { daemon, plugin, route, init },
  );
}

export async function pageCallDone(page: Page): Promise<boolean> {
  return await page.evaluate(() => (window as unknown as { minuteWalk?: { done: boolean } }).minuteWalk?.done === true);
}

export async function pageCallResult<T>(page: Page): Promise<T> {
  await page.waitForFunction(
    () => (window as unknown as { minuteWalk?: { done: boolean } }).minuteWalk?.done === true,
    null,
    { timeout: 30_000 },
  );
  const result = await page.evaluate(
    () =>
      (
        window as unknown as {
          minuteWalk: { value?: unknown; error?: string };
        }
      ).minuteWalk,
  );
  if (result.error !== undefined) throw new Error(result.error);
  return result.value as T;
}
