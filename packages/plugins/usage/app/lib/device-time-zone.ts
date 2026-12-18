import type { PluginClient } from '@ferretry/kernel/manifest';

/** How often a device in continuous use says its zone again (a changed zone is said at once). */
const RESEND_MS = 5 * 60_000;

/** When this device is in use: the page is visible and focused. A background reconnect is never use. */
export interface ForegroundSource {
  readonly active: () => boolean;
  /** Called for a page that became visible or focused, and for any user input; returns how to stop. */
  readonly onUse: (use: () => void) => () => void;
}

export const browserForeground: ForegroundSource = {
  active: () => document.visibilityState === 'visible' && document.hasFocus(),
  onUse: use => {
    const events = ['focus', 'visibilitychange', 'pointerdown', 'keydown'] as const;
    for (const name of events) (name === 'visibilitychange' ? document : window).addEventListener(name, use, true);
    return () => {
      for (const name of events) (name === 'visibilitychange' ? document : window).removeEventListener(name, use, true);
    };
  },
};

/**
 * Says this device's zone to the machine only while the owner is using it: once on mount if the page is in the
 * foreground, then on focus, becoming visible or input. A feed reconnect of an idle laptop reports nothing, so the
 * evening prompt follows the device the owner last used. Uses the background client, so a locked device raises no prompt.
 */
export function reportDeviceTimeZone(
  client: Pick<PluginClient, 'call'>,
  timeZone: () => string,
  foreground: ForegroundSource = browserForeground,
  nowMs: () => number = Date.now,
): () => void {
  const controller = new AbortController();
  let last: { readonly zone: string; readonly at: number } | undefined;
  const use = (): void => {
    if (!foreground.active()) return;
    const zone = timeZone();
    const at = nowMs();
    if (last !== undefined && last.zone === zone && at - last.at < RESEND_MS) return;
    last = { zone, at };
    void client
      .call('POST /v1/usage/time-zone', { body: { timeZone: zone }, signal: controller.signal })
      .catch(() => undefined);
  };
  use();
  const stop = foreground.onUse(use);
  return () => {
    controller.abort();
    stop();
  };
}
