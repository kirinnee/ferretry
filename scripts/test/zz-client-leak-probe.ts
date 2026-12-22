// TEMPORARY PROBE (not for merge): lists every DaemonClient a unit file used and never stopped.
import { appendFileSync } from 'node:fs';
import { relative } from 'node:path';
import { DaemonClient } from '../../packages/app/src/client/daemon-client.ts';

const out = process.env.LEAK_PROBE_OUT ?? '/tmp/leak-probe.tsv';
const root = process.cwd();
const running = (): string => relative(root, Bun.main);
const born = new Map<object, string>();
const stopped = new WeakSet<object>();
const proto = DaemonClient.prototype as unknown as Record<string, unknown>;
for (const name of Object.getOwnPropertyNames(proto)) {
  if (name === 'constructor') continue;
  const desc = Object.getOwnPropertyDescriptor(proto, name);
  if (typeof desc?.value !== 'function') continue;
  const real = desc.value as (...args: unknown[]) => unknown;
  Reflect.set(proto, name, function (this: object, ...args: unknown[]) {
    if (name === 'stop') stopped.add(this);
    else if (!born.has(this)) born.set(this, running());
    return real.apply(this, args);
  });
}
const realSet = globalThis.setTimeout;
globalThis.setTimeout = ((fn: unknown, ms?: number, ...rest: unknown[]) => {
  if (Number(ms) > 1) {
    const stack = new Error().stack ?? '';
    if (stack.includes('planFeedRedial') || stack.includes('planReread'))
      appendFileSync(out, `arm\t${running()}\t${String(Math.round(Number(ms)))}\n`);
  }
  return (realSet as unknown as (...a: unknown[]) => unknown)(fn, ms, ...rest);
}) as unknown as typeof setTimeout;
process.on('exit', () => {
  for (const [client, file] of born) if (!stopped.has(client)) appendFileSync(out, `unstopped\t${file}\n`);
});

import { afterEach } from 'bun:test';
const said = new Set<string>();
afterEach(() => {
  const here = running();
  const counts = new Map<string, number>();
  for (const [client, file] of born)
    if (!stopped.has(client) && file !== here) counts.set(file, (counts.get(file) ?? 0) + 1);
  for (const [file, n] of counts) {
    const key = `${here}\t${file}`;
    if (said.has(key)) continue;
    said.add(key);
    appendFileSync(out, `alive-in\t${here}\tborn-in\t${file}\t${String(n)}\n`);
  }
});
