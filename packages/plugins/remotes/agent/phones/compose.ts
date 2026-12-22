import type { ByteLink, RemoteCapability } from '../../contract/index.ts';
import { createAndroidDriver } from '../drivers/android/driver.ts';
import { androidSystem } from '../drivers/android/system.ts';
import { androidBackend } from './android.ts';
import type { PhoneBackend } from './backend.ts';
import { servePhones } from './serve.ts';

export interface PhoneLanePorts {
  /** Where the Android SDK is (`ANDROID_HOME`), as `fyw run` read it. */
  readonly environment: Readonly<Record<string, string | undefined>>;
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
    if (offers.includes('android'))
      backends.push(androidBackend(createAndroidDriver(androidSystem(ports.environment))));
    return servePhones({ backends, offers, timer: ports.timer, now: ports.now, say: ports.say }, lane);
  };
}
