/**
 * A VERSION WORD: a 40- or 64-character hex word that names a revision, not a credential, in exactly these places.
 *
 * - `github:owner/repo/<40 hex>` (also `gitlab:` and `sourcehut:`), a flake reference, with `#name` or `?dir=` behind it;
 * - `owner/repo@<40 hex>`, an action or a package pinned to a commit;
 * - `rev=<40 hex>` or `ref=<40 hex>` in a GIT address (`git+https://…`, `git://…`, `ssh://git@…`, or one that ends `.git`);
 * - `sha256:<64 hex>`, a content digest (`image@sha256:<64 hex>`).
 *
 * NOT anywhere else: `https://hooks.example.test/<40 hex>` is a real way to write a secret and stays hidden, and so does
 * the value after a credential word. A longer or shorter hex word, one with a letter outside `a-f`, or one with more
 * word glued behind it is no version word.
 *
 * It only says WHERE a version word is ({@link versionWordRanges}); the caller that masks long runs of key-like text
 * (`unnamed.ts`) leaves such a range readable unless the place itself is assigned to a credential name.
 *
 * Linear: every pattern is a fixed shape with bounded classes, and a `rev=` is checked by reading the word before it
 * (at most {@link GIT_WORD} characters), never by a pattern that could start at every character.
 */

/** A version word and where its place starts (the `github:`, the `owner/`, the `rev=` or the `sha256:`). */
export interface VersionWord {
  readonly start: number;
  readonly end: number;
  readonly placeStart: number;
}

const BOUNDARY = '(?![0-9A-Za-z_-])';
const SEGMENT = '[A-Za-z0-9_.-]{1,100}';

/** `github:owner/repo/<40 hex>`: the owner of a sourcehut flake starts with `~`; a `/` after the hex is more path, no version. */
const FLAKE = new RegExp(
  `(?<![A-Za-z0-9_.-])(?:github|gitlab|sourcehut):~?${SEGMENT}/${SEGMENT}/([0-9a-f]{40})(?![0-9A-Za-z/_-])`,
  'gu',
);

/** `owner/repo@<40 hex>`. */
const PINNED = new RegExp(`(?<![A-Za-z0-9_.-])${SEGMENT}/${SEGMENT}@([0-9a-f]{40})${BOUNDARY}`, 'gu');

/** `sha256:<64 hex>`. */
const DIGEST = new RegExp(`(?<![A-Za-z0-9_.-])sha256:([0-9a-f]{64})${BOUNDARY}`, 'gu');

/** `?rev=<40 hex>` or `&ref=<40 hex>`: the address in front of it is read by hand. */
const REVISION = new RegExp(`[?&;](?:rev|ref)=([0-9a-f]{40})${BOUNDARY}`, 'gu');

/** How much of the word in front of a `rev=` is read to know it is a git address. */
const GIT_WORD = 600;

/** Whether the text right before `at` ends a word that is a git address. */
function gitAddressBefore(text: string, at: number): boolean {
  let from = at;
  const floor = Math.max(0, at - GIT_WORD);
  while (from > floor && !/[\s"'`]/u.test(text.charAt(from - 1))) from -= 1;
  const word = text.slice(from, at);
  return /^(?:git\+[a-z+]+:\/\/|git:\/\/|ssh:\/\/git@)/u.test(word) || /\.git(?:[/?#]|$)/u.test(word);
}

/** Every version word in `text`, in the places above, without overlap. */
export function versionWordRanges(text: string): readonly VersionWord[] {
  const found: VersionWord[] = [];
  for (const pattern of [FLAKE, PINNED, DIGEST]) {
    for (const match of text.matchAll(pattern)) {
      const hex = match[1] ?? '';
      const end = match.index + match[0].length;
      const start = end - hex.length;
      found.push({ start, end, placeStart: match.index });
    }
  }
  for (const match of text.matchAll(REVISION)) {
    const hex = match[1] ?? '';
    if (!gitAddressBefore(text, match.index)) continue;
    const end = match.index + match[0].length;
    found.push({ start: end - hex.length, end, placeStart: match.index + 1 });
  }
  // A match leaves its whole input in `RegExp.input` until another regex replaces it: this text may be a file body.
  /(?:)/u.exec('');
  return found.toSorted((a, b) => a.start - b.start);
}
