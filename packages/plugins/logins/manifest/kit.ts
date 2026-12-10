/**
 * What every `manifest/actions/*.actions.ts` fragment of Logins shares: the shape a fragment exports.
 *
 * A fragment is one feature's slice of the manifest (routes, verbs, app actions, panels, hooks, published events). The
 * generator (`scripts/gen/registries.ts`) lists every fragment into the git-ignored `manifest/generated/actions.ts` and
 * `manifest.ts` spreads that, so a feature adds a file and no list in `manifest.ts` is edited. The merged order is the
 * file names sorted as plain strings, and a list's order is part of the package's contract hash, so the numeric prefix
 * is what keeps every entry where the manifest first declared it.
 */
export { manifestFragment as fragment } from '@ferretry/kernel/manifest';
