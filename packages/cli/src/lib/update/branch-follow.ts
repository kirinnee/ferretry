/** A release tag, `v<major>.<minor>.<patch>` with an optional pre-release or build part: an explicit pin, never a branch. */
const VERSION_TAG = /^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/u;

/**
 * Whether a Nix profile element FOLLOWS A BRANCH, and which one.
 *
 * `nix profile install github:<owner>/<repo>/rebuild/preview#v5` records its source as typed. That source names a
 * branch, which moves, so the element can be updated by asking for the branch again. A bare product source, a
 * revision pin (40 hex), a version tag (`v<semver>`), a fork or anything with a query is NOT a branch: those keep
 * the rules they always had.
 *
 * Pure: the answer is the branch name or `undefined`.
 */
export function branchOf(source: string, repository: string): string | undefined {
  if (!source.startsWith(`${repository}/`)) return undefined;
  const ref = source.slice(repository.length + 1);
  if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u.test(ref) || ref.includes('..')) return undefined;
  if (/^[a-f0-9]{40}$/u.test(ref)) return undefined;
  if (VERSION_TAG.test(ref)) return undefined;
  return ref;
}

/**
 * The revision a profile element is locked to, from the locked `url` that `nix profile list --json` gives
 * (`github:<owner>/<repo>/<40-hex>?narHash=…`); `undefined` for anything else.
 */
export function lockedRevision(url: string | undefined, repository: string): string | undefined {
  if (url === undefined || !url.startsWith(`${repository}/`)) return undefined;
  const match = /^([a-f0-9]{40})(?:[?#].*)?$/u.exec(url.slice(repository.length + 1));
  return match?.[1];
}

/** A revision as a person reads it: the first seven characters. */
export const shortRevision = (revision: string): string => revision.slice(0, 7);
