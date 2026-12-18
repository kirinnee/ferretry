import type { PluginClient } from '@ferretry/kernel/manifest';

/** Once on mount and on every reconnect. Uses the background client, so a locked device never raises a prompt. */
export function reportDeviceTimeZone(client: Pick<PluginClient, 'call' | 'feed'>, timeZone: () => string): () => void {
  const controller = new AbortController();
  const report = (): void => {
    void client
      .call('POST /v1/usage/time-zone', {
        body: { timeZone: timeZone() },
        signal: controller.signal,
      })
      .catch(() => undefined);
  };
  report();
  const cancel = client.feed?.subscribeLive(live => {
    if (live) report();
  });
  return () => {
    controller.abort();
    cancel?.();
  };
}
