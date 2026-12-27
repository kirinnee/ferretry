/**
 * The ONE list of names that say "this holds a key or a sign-in" — for files, for the folders that hold them, and for
 * the private folders under a home. Two programs used to keep their own copy and disagreed (`hosts.yml` and `auth.json`
 * were refused only where a folder was listed, `.env` and `*.pem` only where a file was read), so a name one of them hid
 * the other showed. Both now read THIS module: the ferret file reader and index (`core/ferrets` `path-policy.ts`) and
 * the project folder explorer and repo scan (`plugins/projects` `fence.ts`).
 *
 * Pure and total: names in, a verdict out, no IO. Every name is judged after {@link foldName}, so `ID_RSA`, a
 * full-width spelling and an invisible-character spelling are the same name. The list over-matches on purpose — a
 * secret that slips through costs everything, a refused harmless name costs one click.
 *
 * Three questions, kept apart because they have different costs when wrong:
 *
 * - {@link isSecretFileName} — may this FILE be read or listed? (`.env`, `*.pem`, `id_*`, `auth.json`, …)
 * - {@link holdsSignIn} — does a folder's own listing show it IS a sign-in or key folder? Only the sign-in files (a
 *   project folder with a `.env` or an `.npmrc` is an ordinary project, so those never make a folder private).
 * - {@link isPrivateFolder} / {@link isSecretFolderName} — is this FOLDER one that holds keys (`.ssh`, `.config/gh`)?
 */

/** ASCII has no compatibility form, no mark and no invisible code point the fold would drop, so only its case is folded: a
 * project's list folds hundreds of thousands of such names. */
const isAscii = (name: string): boolean => {
  for (let at = 0; at < name.length; at += 1) if (name.charCodeAt(at) > 0x7f) return false;
  return true;
};

/**
 * One name as a filesystem would compare it: Unicode-compatibility-normalized (macOS stores names decomposed, and `ﬁ`
 * or a full-width letter can read as the plain one), marks and invisible code points dropped (an HFS+ volume ignores
 * them), then lower-cased. It over-matches on purpose: on a case-sensitive Linux disk `.SSH` is a different folder, but
 * refusing it costs nothing and a private folder that slips through on a case-insensitive disk costs everything.
 */
export const foldName = (name: string): string =>
  isAscii(name)
    ? name.toLowerCase()
    : name
        .normalize('NFKD')
        .replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, '')
        .toLowerCase();

/**
 * Sign-in files: a folder that directly holds one of these is a sign-in or key folder wherever it sits, and a file with
 * one of these names is never served. Exact names, compared as {@link foldName} folds them.
 */
export const SIGN_IN_FILES: readonly string[] = [
  '.credentials.json',
  'auth.json',
  'hosts.yml',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_ecdsa_sk',
  'id_ed25519_sk',
];

/** Secret-looking file names beyond the sign-in files: matched on the folded name, so `.ENV` and `Server.PEM` match. */
const SECRET_FILE_PATTERNS: readonly RegExp[] = [
  /^\.env$/,
  /^\.env\.(?!(?:example|sample)$).*$/,
  /^secrets?\.ya?ml$/,
  /^secrets?\.enc\.ya?ml$/,
  /^secrets?\.json$/,
  /\.pem$/,
  /\.key$/,
  /^id_rsa/,
  /^id_ed25519/,
  /^id_ecdsa/,
  /^id_dsa/,
  /\.age$/,
  /credentials.*\.json$/,
  // A file named `credentials` with a config or data extension (cargo's `.cargo/credentials.toml`, the AWS console's
  // `credentials.csv`, Jenkins' `credentials.xml`). A code file (`credentials.ts`, `.py`, `.go`, `.rs`) stays ordinary.
  /^credentials\.(?:toml|json|csv|xml|ya?ml|ini|cfg|conf|txt|env|db|sqlite)$/,
  /\.kdbx$/,
  /^\.netrc$/,
  /^\.npmrc$/,
  /^\.pypirc$/,
  /^\.pgpass$/,
  /^\.htpasswd$/,
  /\.p12$/,
  /\.pfx$/,
  /\.jks$/,
  /\.keystore$/,
];

const FOLDED_SIGN_IN: ReadonlySet<string> = new Set(SIGN_IN_FILES.map(foldName));

/** Whether one file name says it holds a key, a secret or a sign-in. */
export const isSecretFileName = (name: string): boolean => {
  const folded = foldName(name);
  return FOLDED_SIGN_IN.has(folded) || SECRET_FILE_PATTERNS.some(pattern => pattern.test(folded));
};

/** Whether a folder's own names show it holds a sign-in or a key. */
export const holdsSignIn = (names: readonly string[]): boolean =>
  names.some(name => FOLDED_SIGN_IN.has(foldName(name)));

/**
 * Folders under a home that hold keys or sign-ins. They are never listed, never entered and never named in a listing of
 * their parent (a name such as `id_work_ed25519` would leak what is there). Relative to the home, by path segment,
 * compared as {@link foldName} folds them: `.config/gh` also refuses `.config/gh/anything` and `.Config/GH`.
 */
export const PRIVATE_FOLDERS: readonly (readonly string[])[] = [
  ['.ssh'],
  ['.gnupg'],
  ['.claude'],
  ['.codex'],
  ['.config', 'gh'],
  ['.aws'],
  ['.kube'],
  ['.docker'],
  ['.config', 'gcloud'],
  ['.password-store'],
  ['.local', 'share', 'keyrings'],
];

const FOLDED_PRIVATE: readonly (readonly string[])[] = PRIVATE_FOLDERS.map(folder => folder.map(foldName));

const startsWith = (segments: readonly string[], prefix: readonly string[]): boolean =>
  prefix.every((part, index) => segments[index] !== undefined && foldName(segments[index] as string) === part);

/** Whether a path relative to a home (segments) is, or is inside, a private folder. */
export const isPrivateFolder = (relative: readonly string[]): boolean =>
  FOLDED_PRIVATE.some(folder => startsWith(relative, folder));

/**
 * Folders that hold nothing but keys, so they are refused at ANY depth by name, with no home to anchor them: a reader
 * that is given a folder and not a home (a ferret's file index) would otherwise list `~/.ssh/config` and
 * `known_hosts` as ordinary files. `.claude`, `.codex` and `.docker` are NOT here — a project keeps its own, and that
 * is ordinary project content; those stay home-anchored in {@link PRIVATE_FOLDERS}.
 */
const SECRET_FOLDER_NAMES: ReadonlySet<string> = new Set(['.ssh', '.gnupg', '.password-store']);

/** Whether one folder name is a key store wherever it sits. */
export const isSecretFolderName = (name: string): boolean => SECRET_FOLDER_NAMES.has(foldName(name));

/**
 * Secret names beyond {@link isSecretFileName} and {@link isSecretFolderName}, judged on the folded name of ONE segment
 * and at ANY depth. They are what a home folder holds that no project does: shell history, a cloud or cluster sign-in,
 * the owner's own scratch secrets, the home of Ferretry and the harness sign-in file `.claude.json`. The harness
 * folders `.claude*` and `.codex*` are NOT here: a repository keeps its own `.claude/` (skills, settings, commands), so
 * they are secret only directly in the person's home folder (see {@link HOME_ONLY_SEGMENT_PATTERNS}). The sign-in files
 * inside them (`.credentials.json`, `auth.json`) are in {@link SIGN_IN_FILES} and stay secret wherever they sit. Deliberately exact where a loose
 * spelling would hide ordinary source: `credentials` is a known sign-in name, `src/credentials.ts` is not.
 */
const SECRET_SEGMENT_PATTERNS: readonly RegExp[] = [
  /^\.secrets/,
  /^\.okta/,
  /^\.ferretry/,
  /^\.claude\.json$/,
  /^\.aws$/,
  /^\.kube$/,
  /^\.git-credentials/,
  /^credentials$/,
  /^\.credentials/,
  /_history$/,
];

/** Names that are secret ONLY when they sit directly in the person's home folder: the harnesses' own homes. */
const HOME_ONLY_SEGMENT_PATTERNS: readonly RegExp[] = [/^\.claude/, /^\.codex/];

/**
 * Where a relative path starts, so a name can be judged against the person's home folder: `root` is the ABSOLUTE real
 * path the relative paths are taken from, `home` the person's home folder (the same kind of path). A name is home-only
 * when the folder it sits in IS the home, whichever side of it the root is on.
 */
export interface SecretPathBase {
  readonly root: string;
  readonly home: string;
}

const pathSegments = (path: string): readonly string[] => path.split('/').filter(segment => segment !== '');

/** Whether the folder that holds `rel`'s segment number `index` is the home folder. */
const sitsInHome = (base: SecretPathBase, segments: readonly string[], index: number): boolean => {
  const home = pathSegments(base.home).map(foldName);
  const holder = [...pathSegments(base.root), ...segments.slice(0, index)].map(foldName);
  return home.length > 0 && holder.length === home.length && holder.every((part, at) => part === home[at]);
};

/**
 * Runs of segments that are secret only together, at any depth: `.docker/config.json` holds a registry sign-in while the
 * rest of `.docker` is ordinary project content (and so is `.config`, whose `gh` and `gcloud` folders hold sign-ins).
 */
const SECRET_SEGMENT_RUNS: readonly (readonly string[])[] = [
  ['.config', 'gh'],
  ['.config', 'gcloud'],
  ['.docker', 'config.json'],
  ['.local', 'share', 'keyrings'],
];

/**
 * Whether a path (segments joined by `/`) names a key, a sign-in or a shell history: THE one predicate every reader
 * that lists or serves files asks — the ferret file list, index, file and media routes (`core/ferrets`) and the
 * project Files list (`plugins/projects`). Every segment is judged, so `a/b/.bash_history` and `.aws/credentials` are
 * secret wherever they sit, and a run such as `.config/gcloud` is secret at any depth. It
 * over-matches on purpose: a secret that slips through costs everything, a refused harmless name costs one click.
 * `.env.example` and `.env.sample` are NOT secret (see `SECRET_FILE_PATTERNS`).
 *
 * `.claude*` and `.codex*` are secret only DIRECTLY in the home folder, which is why `base` exists: a repository's own
 * `.claude/skills/x.md` is ordinary project content. Without a `base` no name is home-anchored (a caller that knows the
 * home MUST pass it); the sign-in files in them are secret either way.
 */
export const isSecretPath = (rel: string, base?: SecretPathBase): boolean => {
  const segments = rel.split('/').filter(segment => segment !== '');
  const folded = segments.map(foldName);
  return (
    segments.some(
      (segment, index) =>
        isSecretFileName(segment) ||
        isSecretFolderName(segment) ||
        SECRET_SEGMENT_PATTERNS.some(pattern => pattern.test(folded[index] as string)) ||
        (base !== undefined &&
          HOME_ONLY_SEGMENT_PATTERNS.some(pattern => pattern.test(folded[index] as string)) &&
          sitsInHome(base, segments, index)),
    ) ||
    folded.some((_name, index) =>
      SECRET_SEGMENT_RUNS.some(run => run.every((part, offset) => folded[index + offset] === part)),
    )
  );
};
