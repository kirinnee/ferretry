/**
 * A port this plugin only `uses`, read so that "not bound yet" is an absent port.
 *
 * `ctx.uses.<name>.current()` answers `undefined` for a plugin that is off, but while the kernel is still BUILDING its
 * plugins it throws instead ("an optional port is unbound during build"). Ferrets announces every ferret's state as the
 * daemon comes up (a converted home has several stopped ones), so the `ferrets.changed` subscriber that marks a project's
 * file index out of date runs inside that window. No ferret's folder is known yet and no index has been built, so there is
 * nothing to mark: absent is the honest answer, and a throw there only made the kernel log `a subscriber failed [projects]`.
 */
export function absentWhileUnbound<T>(read: () => T | undefined): () => T | undefined {
  return () => {
    try {
      return read();
    } catch {
      return undefined;
    }
  };
}
