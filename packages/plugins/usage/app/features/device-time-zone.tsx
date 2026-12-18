import type { BackgroundViewProps } from '@ferretry/app';
import { useEffect } from 'react';
import { reportDeviceTimeZone } from '../lib/device-time-zone.ts';

/** Mounted for every paired daemon, even when no Usage panel is open. */
export function DeviceTimeZone({ client }: BackgroundViewProps) {
  useEffect(() => reportDeviceTimeZone(client, () => Intl.DateTimeFormat().resolvedOptions().timeZone), [client]);
  return null;
}
