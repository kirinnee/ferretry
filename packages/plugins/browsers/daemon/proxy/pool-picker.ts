import type { BrowserProxyMode } from '../../contract/index.ts';

/** One pool entry as the picker sees it: whether Proxies could resolve it (`why` names the secret when not). */
export interface PoolMember {
  readonly name: string;
  readonly usable: boolean;
  readonly why?: string;
}

export type PoolPick =
  | { readonly kind: 'use'; readonly name: string }
  /** Nothing is launched: `sentence` is what the owner reads. A sticky identity waits here rather than take another address. */
  | { readonly kind: 'wait'; readonly sentence: string };

export interface PoolPickRequest {
  readonly identity: string;
  readonly mode: BrowserProxyMode;
  /** The pool entry `browsers.yaml` names for a sticky identity. */
  readonly named: string | undefined;
  /** The entry this identity's last launch used. */
  readonly last: string | undefined;
  /** The whole pool, in name order. */
  readonly members: readonly PoolMember[];
  /** Whether a proxy answers right now. Asked of the entry about to be used only, never of the whole pool. */
  readonly alive: (name: string) => Promise<boolean>;
}

/**
 * Chooses the pool entry one launch uses.
 *
 * STICKY keeps one entry: the named one, else the one used last, else (a first launch) the first that works. When
 * that entry is gone, missing a secret or not answering, the identity WAITS and says so. It never takes another
 * address: a site that sees a logged-in account arrive from a new place may flag it, and that costs the owner more
 * than a browser that is not open.
 * ROTATE takes the next working entry after the last one, so two launches in a row differ whenever the pool holds two.
 * It skips an entry that is down, and waits only when none works.
 */
export async function pickPoolProxy(request: PoolPickRequest): Promise<PoolPick> {
  const { identity, members } = request;
  // A sticky identity that has a proxy to keep says its proxy is gone, rather than that the pool is empty.
  const keeps = request.mode === 'sticky' ? (request.named ?? request.last) : undefined;
  if (members.length === 0 && keeps === undefined)
    return {
      kind: 'wait',
      sentence: `The ${identity} browser uses the proxy pool, and the pool is empty. Add a proxy to proxies.yaml.`,
    };
  if (request.mode === 'sticky') {
    const target = keeps;
    if (target === undefined) return await firstWorking(request, members, 0);
    const member = members.find(found => found.name === target);
    if (member === undefined)
      return holding(
        identity,
        target,
        'is not in the pool any more',
        'It keeps its proxy: add it back, or name another in browsers.yaml.',
      );
    if (!member.usable)
      return holding(identity, target, member.why ?? 'cannot be used', 'It waits and will not take another address.');
    if (!(await request.alive(target)))
      return holding(identity, target, 'is not answering', 'It waits and will not take another address.');
    return { kind: 'use', name: target };
  }
  const after = members.findIndex(found => found.name === request.last) + 1;
  return await firstWorking(request, members, after);
}

/** The first working entry from `start` round the pool; the one used last is tried only when no other works. */
async function firstWorking(
  request: PoolPickRequest,
  members: readonly PoolMember[],
  start: number,
): Promise<PoolPick> {
  const turn = [...members.slice(start), ...members.slice(0, start)];
  const order = [
    ...turn.filter(found => found.name !== request.last),
    ...turn.filter(found => found.name === request.last),
  ];
  for (const member of order)
    if (member.usable && (await request.alive(member.name))) return { kind: 'use', name: member.name };
  return {
    kind: 'wait',
    sentence: `The ${request.identity} browser waits: no proxy in the pool is answering or fully set up. It will not go direct.`,
  };
}

const holding = (identity: string, proxy: string, reason: string, tail: string): PoolPick => ({
  kind: 'wait',
  sentence: `The ${identity} browser is waiting: its proxy "${proxy}" ${reason}. ${tail}`,
});
