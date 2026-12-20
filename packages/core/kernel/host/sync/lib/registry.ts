import type { SyncSource } from '../../../contract/sync.ts';

const KIND = /^[a-z0-9-]+$/;

/** The kind of an object id (`ferret` of `ferret:abc`), or `undefined` when the id has no well-formed kind. */
export function kindOf(id: string): string | undefined {
  const colon = id.indexOf(':');
  if (colon < 1) return undefined;
  const kind = id.slice(0, colon);
  return KIND.test(kind) ? kind : undefined;
}

/**
 * The sources by kind. Built from what plugins contribute NOW (a plugin may turn on or off between two sockets). The
 * first contributor of a kind serves it: a second one with the same kind is ignored, never merged.
 */
export class SyncRegistry {
  readonly #byKind = new Map<string, SyncSource>();

  constructor(sources: readonly SyncSource[]) {
    for (const source of sources)
      if (KIND.test(source.kind) && !this.#byKind.has(source.kind)) this.#byKind.set(source.kind, source);
  }

  /** The source that serves this object id, or `undefined` for an id of no known kind. */
  sourceOf(id: string): SyncSource | undefined {
    const kind = kindOf(id);
    return kind === undefined ? undefined : this.#byKind.get(kind);
  }
}
