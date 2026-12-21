import { Resolver } from 'node:dns/promises';
import { milliseconds } from '@ferretry/std';
import type { Clock } from '../../../contract/ports/clock.ts';

export const PUBLIC_WEB_DNS_TIMEOUT_MS = 5000;
export const PUBLIC_WEB_DNS_GRACE_MS = 300;
export const publicWebResolver = (): Resolver => new Resolver({ timeout: 2000, tries: 2 });
interface Answers {
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
  cancel(): void;
}

/** Two native attempts, within five seconds. Keep every answer; after A succeeds allow AAAA 300 ms more. */
export async function dnsAddresses(
  name: string,
  signal: AbortSignal,
  clock: Clock,
  create: () => Answers = publicWebResolver,
): Promise<readonly string[]> {
  signal.throwIfAborted();
  const resolver = create();
  const abort = (): void => resolver.cancel();
  const cancel = clock.after(milliseconds(PUBLIC_WEB_DNS_TIMEOUT_MS), abort);
  let cancelGrace: (() => void) | undefined;
  signal.addEventListener('abort', abort, { once: true });
  try {
    const ipv4 = resolver.resolve4(name).then(addresses => {
      if (addresses.length > 0) cancelGrace = clock.after(milliseconds(PUBLIC_WEB_DNS_GRACE_MS), abort);
      return addresses;
    });
    const answers = await Promise.allSettled([ipv4, resolver.resolve6(name)]);
    signal.throwIfAborted();
    const addresses = answers.flatMap(answer => (answer.status === 'fulfilled' ? answer.value : []));
    if (addresses.length === 0) throw new Error('public DNS query failed');
    return addresses;
  } finally {
    cancel();
    cancelGrace?.();
    signal.removeEventListener('abort', abort);
  }
}
