/**
 * The harness version installed now, kept for a minute per harness. The cache holds the READ ITSELF (a promise), not its answer, so
 * a list that marks every ferret at once shares one probe instead of starting the tool once per ferret; and a launch asks for a
 * FRESH read, which replaces the cached one, so a launch records the version it really ran on and a later comparison agrees.
 * A harness that cannot be read answers nothing, and nothing is never compared.
 */
export type HarnessVersionReader<Key extends string> = (
  key: Key,
  options?: { readonly fresh?: boolean },
) => Promise<string | undefined>;

export const harnessVersionReader = <Key extends string>(deps: {
  /** What `discover()` of this harness answers (it may start the tool to ask); `undefined` for a harness not installed. */
  readonly discover: (key: Key) => Promise<{ readonly found: boolean; readonly version?: string } | undefined>;
  readonly nowMs: () => number;
  readonly ttlMs: number;
}): HarnessVersionReader<Key> => {
  const held = new Map<Key, { readonly at: number; readonly version: Promise<string | undefined> }>();
  return (key, options) => {
    const hit = held.get(key);
    if (options?.fresh !== true && hit !== undefined && deps.nowMs() - hit.at < deps.ttlMs) return hit.version;
    const version = deps
      .discover(key)
      .then(found => (found?.found === true && found.version !== undefined ? found.version.slice(0, 64) : undefined))
      .catch(() => undefined);
    held.set(key, { at: deps.nowMs(), version });
    return version;
  };
};
