import type { WorkBudget } from '@ferretry/kernel/contract';
import {
  belowHome,
  isAtOrUnder,
  isDeniedName,
  isOtherHome,
  isPrivateBelowHome,
  isSkippedTree,
  privateSpellings,
} from './fence.ts';
import type { FolderBrowser, FolderVerdict } from './port.ts';

/** A verdict, and whether the sign-in look behind it saw the whole folder (`false`: not ruled out past what was read). */
interface ChildLook {
  readonly verdict: Awaited<ReturnType<FolderVerdict>>;
  readonly complete: boolean;
}

/** The policy for ONE request: the verdict on a real path, and whether a real path is a private folder (a link to one included). */
export interface FolderPolicy {
  /**
   * The full verdict on a real path, anywhere on the disk: not in a skipped tree (`outside`), not private (`private`: a
   * private folder by name or by where it REALLY is, another user's home, the macOS `~/Library`), and no folder from the first
   * below the anchor down to it holds a sign-in file. The anchor is the home for a path inside it and `/` for one outside
   * (the home itself often holds a sign-in file and is the starting point; `/` is not a place that has one).
   */
  readonly verdict: FolderVerdict;
  /**
   * `verdict`, with what the sign-in look could NOT see said too, over the folder AND every ancestor: `complete: false` is a
   * folder on the way (or the folder itself) with more names than were read for the spelling-fold look. `verdict` accepts such
   * a place (width alone never makes one private); a reader that must not open an unproved place (the repository scan and the
   * explorer's listing) asks this and fails closed. The owner's own home is the anchor and is never looked at, so it is complete.
   */
  readonly look: (real: string) => Promise<ChildLook>;
  /**
   * The verdict for a folder directly inside one that `verdict` already accepted: the same judgment, with the ancestors not
   * asked again (they are the parent's, already proved), so a wide folder costs one sign-in look per child, not one per
   * ancestor per child.
   */
  readonly child: FolderVerdict;
  /**
   * `child`, with what the sign-in look could NOT see said too: `complete: false` is a folder with more names than were read
   * for the spelling-fold look, so a differently spelled marker past the bound is not ruled out. `child` itself accepts such
   * a folder (width alone never makes one private); a reader that must not expose an unproved folder (the repository scan)
   * asks this and skips it.
   */
  readonly childLook: (real: string) => Promise<ChildLook>;
  /**
   * `childLook` for a reader that already holds the folder open: the same judgment of the place, with the names read by
   * `names` (asked only when the place itself is accepted, never for the anchor) instead of by path from the disk.
   */
  readonly heldLook: (real: string, names: () => Promise<boolean | 'partial'>) => Promise<ChildLook>;
  /** `verdict`, but a place outside the home is `outside` and the outside-home gate is never asked: what a folder is MADE in. */
  readonly confined: FolderVerdict;
  /** Whether a real path is at or under where any private folder REALLY is, or is in another user's home. */
  readonly isPrivateReal: (real: string) => boolean;
  /** Whether a real path is in a tree a project is never read from (pseudo filesystems, the nix store, …). */
  readonly isSkippedReal: (real: string) => boolean;
  /** Asks the outside-home gate, once per request (a no-op without one): called before the disk is touched for a path named outside the home. */
  readonly enterOutside: () => Promise<void>;
}

/** How one policy treats a folder it has already looked at. */
export interface FolderPolicyOptions {
  /**
   * Remember each look for the life of this policy (one request, never across requests or callers): a folder is looked at
   * once and every later verdict that needs it (an ancestor of every child, a child judged again when it is opened) is
   * answered from that look. Off by default: a reader that re-judges a HELD folder (the build's pins re-judge it after the
   * pin, to catch a swap) wants a fresh look each time. The repository scan turns it on, because it judges a wide folder
   * as an ancestor of every one of its children and, without this, paid that folder's whole listing once per child.
   * What a remembered look can miss is a sign-in file made in a folder AFTER it was looked at in the same request.
   */
  readonly remember?: boolean;
  /**
   * A reader on a deadline passes its budget: every sign-in look is asked with it, so no listing starts once it is spent and one
   * running stops where it stands. A look cut short is `complete: false` (not proved free of a marker), never accepted.
   */
  readonly budget?: WorkBudget;
}

/**
 * The ONE privacy policy every folder reader shares (the explorer and the repository scan): the real path (never the
 * spelling alone) is not in a skipped tree, is not a private folder (by name, and by where each private folder REALLY is:
 * `~/.gnupg` linked to `~/dotfiles/gnupg` makes both private) or another user's home, and no folder from the first below the
 * anchor down to it holds a sign-in file. Where each private folder really is is read once.
 *
 * It does not fence the home: a project can be anywhere. `outsideHome` is what a reader that is NOT the owner at the
 * machine must pass to look at a place outside it (a remote device needs `filesystem.configure`): it is asked once per
 * request, before anything else is said about a real path outside the home, and a refusal is the error it throws. The
 * repository scan hands it the same gate for the project folder's RESOLVED place; a reader with no gate has none.
 */
export async function folderPolicy(
  browser: FolderBrowser,
  home: string,
  outsideHome?: () => Promise<void>,
  options: FolderPolicyOptions = {},
): Promise<FolderPolicy> {
  const roots = await browser.realPaths(privateSpellings(home));
  const isPrivateReal = (real: string): boolean =>
    roots.some(root => isAtOrUnder(real, root)) || isOtherHome(real, home);
  const isSkippedReal = (real: string): boolean => isSkippedTree(real, home);
  let asked: Promise<void> | undefined;
  const enterOutside = (): Promise<void> => {
    if (outsideHome === undefined) return Promise.resolve();
    asked ??= outsideHome();
    return asked;
  };
  const judge = async (
    real: string,
    signInOf: (segments: readonly string[], anchor: string) => Promise<boolean | 'partial'>,
  ): Promise<ChildLook> => {
    const below = belowHome(real, home);
    if (below === undefined) await enterOutside();
    if (isSkippedReal(real)) return { verdict: 'outside', complete: true };
    if ((below !== undefined && isPrivateBelowHome(below)) || isPrivateReal(real))
      return { verdict: 'private', complete: true };
    const segments = below ?? real.split('/').filter(segment => segment !== '');
    // The shared name list on every real path component (below the home, or from `/` outside it): `/srv/.ssh` is no softer
    // than `~/.ssh`, and the sign-in marker alone would miss a key store that holds none.
    if (segments.some(isDeniedName)) return { verdict: 'private', complete: true };
    const signIn = await signInOf(segments, below === undefined ? '' : home.replace(/\/+$/, ''));
    return signIn === true
      ? { verdict: 'private', complete: true }
      : { verdict: undefined, complete: signIn !== 'partial' };
  };
  // With `remember`: ONE disk look per folder per request. A folder is looked at (every marker, then every name) the first time any verdict
  // needs it and never again: a wide parent is an ancestor of every one of its children, and a walk that asked again for
  // each would pay the parent's whole listing once per child (the repo scan did, ~1 folder/s). The answer is kept as the
  // PROMISE, so two verdicts racing for one folder share the one look. What it keeps is the same answer the look gave, so
  // no rule moves and nothing a caller may see widens; the only thing a request no longer notices is a sign-in file made
  // in a folder AFTER that folder was looked at in this same request (the same path-snapshot GAP `adapter.ts` states).
  const lookedAt = new Map<string, Promise<boolean | 'partial'>>();
  const signInAt = (path: string): Promise<boolean | 'partial'> => {
    if (options.remember !== true) return browser.holdsSignIn(path, options.budget);
    const known = lookedAt.get(path);
    if (known !== undefined) return known;
    const fresh = browser.holdsSignIn(path, options.budget);
    lookedAt.set(path, fresh);
    return fresh;
  };
  // The same for a whole judgment: the real path's verdict is one fact per request, so a walk that re-judges a folder it
  // already judged (once as a child, again when it is opened, twice more when it is held) does no work at all.
  const memo = (kind: (real: string) => Promise<ChildLook>): ((real: string) => Promise<ChildLook>) => {
    if (options.remember !== true) return kind;
    const kept = new Map<string, Promise<ChildLook>>();
    return real => {
      const known = kept.get(real);
      if (known !== undefined) return known;
      const fresh = kind(real);
      kept.set(real, fresh);
      return fresh;
    };
  };
  const look = memo(real =>
    judge(real, async (segments, anchor) => {
      let path = anchor;
      let partial = false;
      for (const segment of segments) {
        path = `${path}/${segment}`;
        const seen = await signInAt(path);
        if (seen === true) return true;
        if (seen === 'partial') partial = true;
      }
      return partial ? 'partial' : false;
    }),
  );
  const verdict: FolderVerdict = async real => (await look(real)).verdict;
  const childLook = memo(real => judge(real, async segments => (segments.length > 0 ? await signInAt(real) : false)));
  const heldLook: FolderPolicy['heldLook'] = (real, names) =>
    judge(real, async segments => (segments.length > 0 ? await names() : false));
  const child: FolderVerdict = async real => (await childLook(real)).verdict;
  const confined: FolderVerdict = async real => (belowHome(real, home) === undefined ? 'outside' : verdict(real));
  return { verdict, look, child, childLook, heldLook, confined, isPrivateReal, isSkippedReal, enterOutside };
}
