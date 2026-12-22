import type { ByteLink, RemoteCapability } from '../../contract/index.ts';
import type { createAndroidDriver } from '../drivers/android/driver.ts';
import { androidBackend } from './android.ts';
import type { PhoneBackend } from './backend.ts';
import { servePhones } from './serve.ts';

export interface PhoneLanePorts {
  readonly android: ReturnType<typeof createAndroidDriver>;
  readonly timer: (delayMs: number, run: () => void) => () => void;
  readonly now: () => number;
  readonly say: (line: string) => void;
}

/**
 * The worker's phones lane, composed: which drivers serve it follows what THIS link's hello offered (a worker that offered no
 * Android never touches adb for the daemon). `fyw run` and the integration proof both call this, so what the proof runs is what runs.
 */
export function phoneLane(ports: PhoneLanePorts): (lane: ByteLink, offers: readonly RemoteCapability[]) => () => void {
  return (lane, offers) => {
    const backends: PhoneBackend[] = [];
    if (offers.includes('android')) backends.push(androidBackend(ports.android));
    return servePhones({ backends, offers, timer: ports.timer, now: ports.now, say: ports.say }, lane);
  };
}
