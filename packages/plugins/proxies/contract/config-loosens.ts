import type { Loosens } from '@ferretry/kernel/contract';
import { workerApprovalMatches, type PoolEntry, type ProxiesFile } from './wire.ts';

const credentials = (entry: PoolEntry | undefined): string => `${entry?.username ?? ''}|${entry?.password ?? ''}`;

/**
 * `proxies.yaml` loosens when traffic could newly reach a proxy, or leak around one. A proxy sees every host that goes
 * through it, and its credential references are sent to whatever address is written, so a writer could otherwise aim a
 * stored secret at a server of its choosing (the same reason as `browsers.yaml`). Held for the owner:
 *
 * - a proxy NEW to the pool, or an existing one re-aimed (its address changed);
 * - an existing proxy given other credentials (a reference pointing at a different secret; adding a name nobody had
 *   referenced is held by the kernel's own rule as well);
 * - the machine switch newly routed through a proxy, or re-aimed at a different one;
 * - `onDown: direct`, because a dead proxy then sends traffic out the machine's own address.
 *
 * Applied at once: removing a proxy, turning the machine switch `off`, `onDown: stop`, and a narrower scope.
 * A first file (no before) counts every proxy as new. v1 takes only `scope: [ferrets]`, so no scope can widen yet;
 * the day another word is accepted, adding one MUST join this list.
 */
export const proxiesLoosens: Loosens<ProxiesFile> = (before, after) => {
  const sentences: string[] = [];
  for (const [name, entry] of Object.entries(after.pool)) {
    const was = before?.pool[name];
    if (was === undefined) sentences.push(`the pool gains the proxy "${name}" at ${entry.url}`);
    else if (was.url !== entry.url) sentences.push(`the proxy "${name}" now points at ${entry.url}`);
    else if (credentials(was) !== credentials(entry))
      sentences.push(`the proxy "${name}" now signs in with other secrets`);
  }
  const via = after.machine.via;
  if (via !== 'off' && via !== (before?.machine.via ?? 'off'))
    sentences.push(`everything the ferrets start now goes through the proxy "${via}"`);
  if (after.machine.onDown === 'direct' && (before?.machine.onDown ?? 'stop') !== 'direct')
    sentences.push('when the proxy is down, traffic now goes out directly instead of stopping');
  const had = new Set(before?.machine.scope ?? ['ferrets']);
  if (after.machine.scope.some(scope => !had.has(scope))) sentences.push('the machine switch now covers more traffic');
  for (const approval of after.machine.workerApprovals ?? [])
    if (
      !(before?.machine.workerApprovals ?? []).some(was =>
        workerApprovalMatches(was, approval.worker, approval.proxy, approval.signIn),
      )
    )
      sentences.push(
        `Let ${approval.workerName} (${approval.worker}) use the sign-in of ${approval.proxy} at ${approval.signIn.url}`,
      );
  return sentences;
};
