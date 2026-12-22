/** Puts the call meter on the daemon's ports (Linux only: elsewhere nothing is measured and the port is absent). */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { type CallMeterClient, callMeterClient } from './client.ts';

const ADOPT_EVERY_MS = 30_000;

export function startCallMeter(
  kernel: KernelPorts,
  ferrets: FerretsApi,
  warn: (sentence: string) => void,
  platform: string,
): CallMeterClient | undefined {
  if (platform !== 'linux') return undefined;
  const client = callMeterClient({
    workers: kernel.workers,
    clock: kernel.clock,
    feed: () => ferrets.tailFeed,
    identity: async ferret => await (await ferrets.harness?.(ferret as FerretId))?.processIdentity?.(),
    shed: () => kernel.loop.machineHold?.()?.shedOptional === true,
    live: async () => (await ferrets.list({ live: true })).map(f => f.id),
    warn,
  });
  const cancel = kernel.clock.every(milliseconds(ADOPT_EVERY_MS), () => void client.adopt());
  kernel.clock.after(milliseconds(5_000), () => void client.adopt());
  kernel.lifecycle.onStop(() => {
    cancel();
    client.close();
  });
  return client;
}
