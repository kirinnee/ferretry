import { MAX_COUNT, type RemoteCapability } from '../contract/index.ts';

/** What one hello says: the names a worker offers and, for those that come in numbers, how many. */
export interface Advertisement {
  readonly offers: readonly RemoteCapability[];
  readonly counts: Readonly<Partial<Record<RemoteCapability, number>>>;
}

type Apple = 'ios' | 'ipados' | 'watchos';

export interface AdvertisePorts {
  readonly requested: readonly RemoteCapability[];
  /** `android × N` from what adb sees now. */
  readonly androidCount: () => Promise<{ readonly count: number; readonly note?: string }>;
  /** `ios`, `ipados`, `watchos` × N from what simctl lists now. A machine without Xcode says nothing but a note. */
  readonly appleCounts?: () => Promise<{
    readonly counts: Readonly<Partial<Record<Apple, number>>>;
    readonly note?: string;
  }>;
  /** Why this machine cannot run a browser for the daemon, or `undefined` when it can. */
  readonly browserRefusal?: () => string | undefined;
  readonly say: (line: string) => void;
}

const isApple = (name: RemoteCapability): name is Apple => name === 'ios' || name === 'ipados' || name === 'watchos';

/**
 * Worked out afresh at every dial, so a phone plugged in or a simulator defined since the last link is in the next hello. An offer
 * with nothing behind it is left out, with one line saying why, rather than offered as something that cannot run. A count is held
 * to `MAX_COUNT`, the most a hello may say.
 */
export async function advertise(ports: AdvertisePorts): Promise<Advertisement> {
  const counts: Partial<Record<RemoteCapability, number>> = {};
  const offers: RemoteCapability[] = [];
  let apple: Awaited<ReturnType<NonNullable<AdvertisePorts['appleCounts']>>> | undefined;
  for (const name of ports.requested) {
    if (name === 'browser') {
      const refusal = ports.browserRefusal?.();
      if (refusal !== undefined) ports.say(`Not offering browser: ${refusal}`);
      else offers.push(name);
      continue;
    }
    if (name === 'android') {
      const seen = await ports.androidCount();
      if (seen.count === 0) {
        ports.say(`Not offering android: ${seen.note ?? 'adb sees no phone here.'}`);
        continue;
      }
      counts.android = Math.min(seen.count, MAX_COUNT);
    } else if (isApple(name)) {
      apple ??= (await ports.appleCounts?.()) ?? { counts: {}, note: 'this worker cannot show Apple simulators.' };
      const seen = apple.counts[name] ?? 0;
      if (seen === 0) {
        ports.say(`Not offering ${name}: ${apple.note ?? `no ${name} simulator is defined here.`}`);
        continue;
      }
      counts[name] = Math.min(seen, MAX_COUNT);
    }
    offers.push(name);
  }
  if (offers.length === 0) throw new Error('nothing this machine offers is available right now');
  return { offers, counts };
}
