/** Tells the daemon the device's time zone while a person is using the app, so it counts their "today" in it. */
import type { BackgroundViewProps } from '@ferretry/app';
import { useEffect } from 'react';
import { usageRoutes } from '../api.ts';

const RESEND_MS = 5 * 60_000;
const EVENTS = ['focus', 'visibilitychange', 'pointerdown', 'keydown'] as const;

export function DeviceTimeZone({ client }: BackgroundViewProps) {
  useEffect(() => {
    const api = usageRoutes(client);
    const controller = new AbortController();
    let last: { readonly zone: string; readonly at: number } | undefined;
    let sending: string | undefined;
    const report = (): void => {
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const at = Date.now();
      if (sending === zone || (last?.zone === zone && at - last.at < RESEND_MS)) return;
      sending = zone;
      api
        .reportTimeZone({ body: { timeZone: zone }, signal: controller.signal })
        .then(() => {
          last = { zone, at };
        })
        .catch(() => undefined)
        .finally(() => {
          sending = undefined;
        });
    };
    const target = (name: string): EventTarget => (name === 'visibilitychange' ? document : window);
    report();
    for (const name of EVENTS) target(name).addEventListener(name, report, true);
    return () => {
      controller.abort();
      for (const name of EVENTS) target(name).removeEventListener(name, report, true);
    };
  }, [client]);
  return null;
}
