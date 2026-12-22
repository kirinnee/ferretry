import type { ByteLink, RemoteCapability } from '../../contract/index.ts';
import { createAndroidDriver } from '../drivers/android/driver.ts';
import { androidSystem } from '../drivers/android/system.ts';
import { androidBackend } from './android.ts';
import type { PhoneBackend } from './backend.ts';
import { Flights } from './flights.ts';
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
 * The calls in flight are counted in ONE place for the worker's whole life (`Flights`), not per link: a redial starts over the old
 * children, never fresh.
 */
export function phoneLane(
  ports: PhoneLanePorts,
  /** The lane server: a TEST SEAM, a test passes a spy to see what every link is given; nothing in the product passes it. */
  serve: typeof servePhones = servePhones,
): (lane: ByteLink, offers: readonly RemoteCapability[]) => () => void {
  const flights = new Flights();
  return (lane, offers) => {
    const backends: PhoneBackend[] = [];
    if (offers.includes('android'))
      backends.push(androidBackend(createAndroidDriver(androidSystem(ports.environment))));
    return serve({ backends, offers, flights, timer: ports.timer, now: ports.now, say: ports.say }, lane);
  };
}
