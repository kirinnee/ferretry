/**
 * What a copy of the home never takes and a way back never puts back — ONE list, composed from the manifests, so a
 * store added tomorrow is in the copy by itself and a secret added tomorrow is already out of it.
 *
 * Two reasons, one sentence each:
 *  - `private`: the plugin declared it private (`privacy.private`, `./privacy.ts`): a sign-in, a paired device, a token,
 *    the daemon's identity, a vault, a ledger of money spent. A copy would be a second place a credential lies, and an
 *    old copy of the device list would let a revoked device in again. The fence already reads this list, so there is no
 *    second spelling of "secret".
 *  - `outside-writer`: a program other than the daemon writes it (a harness in its own home, the shared history pool a
 *    harness appends to, a lease `fy history claim` writes with no daemon running, a folder a child downloads into). A
 *    copy of a file somebody else keeps writing is stale the moment it is made, and putting it back would hand a
 *    harness a chat that went back in time.
 *
 * Pure and total. A place is HOME-relative (`state/<plugin>/<path>`); a `*` segment stands for any one segment.
 */
import { placeCovers } from '../contract/copies.ts';
import type { StateFileDef } from '../contract/define.ts';
import { poolStateFolder } from './history-pool.ts';
import { privatePlaces } from './privacy.ts';
import type { Manifest } from './types.ts';

type CopySkipWhy = 'private' | 'outside-writer';

export interface CopySkip {
  /** Home-relative, forward slashes, no trailing slash; a `*` segment matches any one segment. */
  readonly place: string;
  readonly why: CopySkipWhy;
}

/** The kernel-made roots a program other than the daemon writes in: a harness's home, and what a child downloads. */
const OUTSIDE_WRITER_ROOTS: readonly string[] = ['agent-homes', 'downloads'];

type SkipInput = Pick<Manifest, 'id' | 'privacy' | 'data' | 'permissions'>;

/** The folder a state def names (`conversation-leases/*` is `conversation-leases`), or the file itself. */
const placeOfDef = (plugin: string, def: Pick<StateFileDef, 'path'>): string =>
  `state/${plugin}/${def.path.endsWith('/*') ? def.path.slice(0, -2) : def.path}`;

/** The places of ONE manifest that another program writes: roots it holds, its history pool, defs that say so. */
function outsideWriterPlaces(manifest: SkipInput): readonly string[] {
  const states = manifest.data?.state ?? [];
  const places: string[] = [];
  for (const root of manifest.permissions?.roots ?? [])
    if (OUTSIDE_WRITER_ROOTS.includes(root)) places.push(`state/${manifest.id}/${root}`);
  const pool = manifest.permissions?.historyPool;
  const folder = pool === undefined ? undefined : poolStateFolder(pool, states);
  if (folder !== undefined) places.push(`state/${manifest.id}/${folder}`);
  for (const def of states) if (def.outsideWriter === true) places.push(placeOfDef(manifest.id, def));
  return places;
}

/**
 * Every skip of every loaded plugin, each once (a place that is both private and outside-written says `private`), in a
 * fixed order. A plugin that is turned off or absent still counts when its manifest is handed in: the list is a fact of
 * the BUILD, not of what is switched on.
 */
export function composeCopySkips(manifests: readonly SkipInput[]): readonly CopySkip[] {
  const found = new Map<string, CopySkipWhy>();
  for (const manifest of manifests) {
    for (const place of privatePlaces(manifest)) found.set(place, 'private');
    for (const place of outsideWriterPlaces(manifest)) if (!found.has(place)) found.set(place, 'outside-writer');
  }
  return [...found.entries()].map(([place, why]) => ({ place, why })).sort((a, b) => (a.place < b.place ? -1 : 1));
}

/** The first skip that covers `path`, or `undefined` when the copy may take it. */
export function skipFor(skips: readonly CopySkip[], path: string): CopySkip | undefined {
  return skips.find(skip => placeCovers(skip.place, path));
}

/** A private file this build reads in exactly one `format`, and where it lies (home-relative; a `*` segment matches one). */
export interface PrivateFormat {
  readonly place: string;
  readonly format: number;
}

/**
 * The private files whose form this build knows: a copy never holds them, so a way back cannot bring back an old form of
 * one, and the build that goes back must find out BEFORE it moves anything that a newer build wrote one in a form it
 * cannot read. Only `json` and `jsonl` files say their format in their first bytes; a private database says it through
 * its own schema, which the build that opens it checks and refuses untouched.
 */
export function privateFormats(manifests: readonly SkipInput[]): readonly PrivateFormat[] {
  const found: PrivateFormat[] = [];
  for (const manifest of manifests) {
    const places = privatePlaces(manifest);
    for (const def of manifest.data?.state ?? []) {
      if (def.store !== 'json' && def.store !== 'jsonl') continue;
      const place = placeOfDef(manifest.id, def);
      if (places.some(declared => placeCovers(declared, place))) found.push({ place, format: def.format });
    }
  }
  return found.sort((a, b) => (a.place < b.place ? -1 : 1));
}
