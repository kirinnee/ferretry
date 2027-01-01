import { COMMANDS_OFFER, MAX_COUNT, type RemoteCapability, type WorkerOffer } from '../contract/index.ts';

/** What one hello says: the names a worker offers and, for those that come in numbers, how many. */
export interface Advertisement {
  readonly offers: readonly RemoteCapability[];
  readonly counts: Readonly<Partial<Record<RemoteCapability, number>>>;
}

type Apple = 'ios' | 'ipados' | 'watchos';

export interface AdvertisePorts {
  readonly requested: readonly WorkerOffer[];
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

/** A count held to `MAX_COUNT`, the most a hello may say: the worker says so rather than offering a number that will be clipped. */
const capped = (count: number, name: RemoteCapability, say: (line: string) => void): number => {
  if (count <= MAX_COUNT) return count;
  say(`Offering ${MAX_COUNT} of ${name}: Ferretry lists at most ${MAX_COUNT} (this machine has ${count}).`);
  return MAX_COUNT;
};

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
    // Always there when it was asked for, and said by the link itself (it is no count of things on this machine).
    if (name === COMMANDS_OFFER) continue;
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
      counts.android = capped(seen.count, 'android', ports.say);
    } else if (isApple(name)) {
      apple ??= (await ports.appleCounts?.()) ?? { counts: {}, note: 'this worker cannot show Apple simulators.' };
      const seen = apple.counts[name] ?? 0;
      if (seen === 0) {
        ports.say(`Not offering ${name}: ${apple.note ?? `no ${name} simulator is defined here.`}`);
        continue;
      }
      counts[name] = capped(seen, name, ports.say);
    }
    offers.push(name);
  }
  if (offers.length === 0 && !ports.requested.includes(COMMANDS_OFFER))
    throw new Error('nothing this machine offers is available right now');
  return { offers, counts };
}
