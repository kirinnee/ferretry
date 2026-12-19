import type { RemoteCapability } from '../contract/index.ts';

/** What one hello says: the names a worker offers and, for those that come in numbers, how many. */
export interface Advertisement {
  readonly offers: readonly RemoteCapability[];
  readonly counts: Readonly<Partial<Record<RemoteCapability, number>>>;
}

export interface AdvertisePorts {
  readonly requested: readonly RemoteCapability[];
  /** `android × N` from what adb sees now. */
  readonly androidCount: () => Promise<{ readonly count: number; readonly note?: string }>;
  /** Why this machine cannot run a browser for the daemon, or `undefined` when it can. */
  readonly browserRefusal?: () => string | undefined;
  readonly say: (line: string) => void;
}

/**
 * Worked out afresh at every dial, so a phone plugged in or an emulator defined since the last link is in the next hello. An offer
 * of `android` with no phone behind it is left out, with one line saying why, rather than offered as something that cannot run.
 */
export async function advertise(ports: AdvertisePorts): Promise<Advertisement> {
  const counts: Partial<Record<RemoteCapability, number>> = {};
  const offers: RemoteCapability[] = [];
  for (const name of ports.requested) {
    if (name === 'browser') {
      const refusal = ports.browserRefusal?.();
      if (refusal !== undefined) ports.say(`Not offering browser: ${refusal}`);
      else offers.push(name);
      continue;
    }
    if (name !== 'android') {
      offers.push(name);
      continue;
    }
    const seen = await ports.androidCount();
    if (seen.count === 0) {
      ports.say(`Not offering android: ${seen.note ?? 'adb sees no phone here.'}`);
      continue;
    }
    offers.push(name);
    counts.android = seen.count;
  }
  if (offers.length === 0) throw new Error('nothing this machine offers is available right now');
  return { offers, counts };
}
