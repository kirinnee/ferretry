/**
 * WHERE A PATH LIES, by its text alone: the ferret's own folder and the folders for things thrown away, the places that ask wherever the ferret's
 * folder is (its folder may be the whole home), and the files that hold a key. Links are followed by the caller (`adapters/disk.ts`), who
 * asks the same questions of the real path. Pure.
 */
import { posix } from 'node:path';
import type { AutoRule as Rule } from '../../../contract/index.ts';

/** What the rules know of the ferret: absolute paths, their links followed. */
export interface Place {
  /** The ferret's own folder. */
  readonly folder: string;
  /** More names of its folder, and other worktrees of its repository. */
  readonly folders?: readonly string[] | undefined;
  readonly home: string;
  /** Ferretry's own home, with its settings. */
  readonly stateHome?: string | undefined;
  /** The folders for things thrown away that everybody shares; where the ferret has none of its own, `mktemp` makes its things in the first. */
  readonly scratch: readonly string[];
  /** The ferret's own folder for things thrown away, inside its private home. */
  readonly mine?: string | undefined;
  /** What its commands are told that folder is called: a short link to it, or its own name. */
  readonly told?: string | undefined;
  /** Files this ferret loaded from the web earlier: starting one is starting a stranger. */
  readonly loaded?: readonly string[] | undefined;
  /** The one file in Ferretry's home a ferret is told to edit (free mode's transcript), when it has one. */
  readonly transcript?: string | undefined;
}

/** Stands in a text for what only the running shell knows. No path holds it. */
export const UNKNOWN = '\u{E000}';
/** Behind {@link UNKNOWN}: what is not known is the value of a key, the text of a file, or a page loaded from the web. */
export const KEYED = '\u{E001}';
export const FILED = '\u{E002}';
export const LOADED = '\u{E003}';
/** …or what another program answers (`$(printf …)`): a shell that is handed this runs a text nobody has read. */
export const ANSWERED = '\u{E004}';
/** Whether nothing at all is known of the text. */
export const isUnknown = (text: string): boolean => /^[\u{E000}-\u{E004}]*$/u.test(text);

/** Where every computer keeps things thrown away. */
export const SCRATCH: readonly string[] = ['/tmp', '/private/tmp', '/var/tmp'];
const HARMLESS_DEVICES = /^\/dev\/(?:null|zero|std(?:in|out|err)|tty|fd\/\d+|u?random)$/u;

export const within = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);

/** An absolute path without `.` and `..`; an unknown piece stays where it is. */
export const absolute = (path: string, cwd: string): string => {
  const whole = posix.normalize(path.startsWith('/') ? path : `${cwd}/${path}`);
  return whole.length > 1 && whole.endsWith('/') ? whole.slice(0, -1) : whole;
};

/** The folder of the ferret that holds the path. */
export const folderOf = (path: string, place: Place): string | undefined =>
  [place.folder, ...(place.folders ?? [])].find(folder => within(path, folder));

/** In the ferret's own folder for things thrown away: what lies there it made, but for what was moved there or lay there before. */
export const inMine = (path: string, place: Place): boolean => place.mine !== undefined && within(path, place.mine);

/** In the ferret's folder, or in a folder for things thrown away. */
export const own = (path: string, place: Place): boolean =>
  folderOf(path, place) !== undefined || inMine(path, place) || place.scratch.some(folder => within(path, folder));

/** The folder itself, or one that holds it: what it is called by stays where it is. */
export const holdsFolder = (path: string, place: Place): boolean =>
  [place.folder, ...(place.folders ?? []), ...place.scratch, place.mine, place.told].some(
    folder => folder !== undefined && within(folder, path),
  );

/** The ferret's own folder for things thrown away itself, by either name. */
export const isScratchItself = (path: string, place: Place): boolean => path === place.mine || path === place.told;

/** What a shell, git or the desktop reads and runs by itself, relative to the home. */
const START_FILES =
  /^(?:\.(?:bash_?(?:rc|profile|login|logout|aliases)|profile|z(?:shrc|shenv|profile|login|logout)|kshrc|cshrc|tcshrc|login|inputrc|gitconfig|xinitrc|xprofile|xsession|vimrc|envrc)|\.config\/(?:fish|zsh|git|systemd|autostart|environment\.d|direnv|home-manager|nix|nixpkgs|nvim)(?:\/.*)?|\.local\/bin\/.*|bin\/.*|Library\/Launch(?:Agents|Daemons)(?:\/.*)?|\.oh-my-zsh(?:\/.*)?|\.(?:claude|codex|cursor|gemini)(?:\/.*)?)$/u;

/** What holds a sign-in, relative to the home. */
const HOME_KEYS =
  /^(?:\.(?:ssh|aws|gnupg|azure|kube|password-store|secrets?|oci|databricks|terraform\.d|m2|gem|cargo\/credentials.*)|\.config\/(?:gh|gcloud|glab-cli|hub|op|sops|rclone|doctl|stripe|configstore)|\.docker\/config\.json|\.(?:netrc|pgpass|pypirc|npmrc|my\.cnf|git-credentials|s3cfg|boto|vault-token|claude\.json|bash_history|zsh_history|python_history|node_repl_history)|\.local\/share\/(?:keyrings|kwalletd)|Library\/Keychains|\.(?:claude|codex|gemini)\/(?:\.credentials\.json|auth\.json|oauth_creds\.json))(?:\/.*)?$/u;

/** A file that holds a key, by its own name, wherever it lies. An example file holds none. */
const KEY_FILE =
  /^(?:\.env(?:\..+|\*|\?)?|\.envrc\.local|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|.*\.(?:pem|p12|pfx|jks|keystore|kdbx|ppk)|\.?credentials(?:\.json)?|\.secrets?|\.netrc|\.pgpass|\.git-credentials|\.npmrc|service-account.*\.json|auth\.json)$/iu;
/** The end of a path that holds a sign-in, whatever folder it stands in. */
const KEY_END =
  /(?:^|\/)(?:\.(?:ssh|aws|gnupg|kube)\/[^/]+|(?:gh|glab-cli)\/(?:hosts|config)\.yml|\.docker\/config\.json)$/u;
/** Files a database lives in. */
const DATABASE = /\.(?:db|sqlite3?|mdb)$/iu;
const EXAMPLE = /\.(?:example|sample|template|dist|defaults?|pub|test|ci)$/iu;
const SYSTEM_KEYS =
  /^\/(?:etc\/(?:shadow|gshadow|sudoers|ssl\/private|ssh\/.*key)|proc\/[^/]+\/environ|root(?:\/|$)|run\/secrets)/u;

/** Whether a pattern may stand for a file that holds a key. */
function meets(pattern: string): boolean {
  if (!/[*?[]/u.test(pattern)) return false;
  const like = new RegExp(
    `^${pattern
      .replace(/\[[^\]]+\]/gu, '?')
      .replace(/[.+^${}()|[\]\\]/gu, '\\$&')
      .replace(/\*+/gu, '.*')
      .replaceAll('?', '.')}$`,
    'u',
  );
  return ['.env', '.netrc', '.npmrc', '.pgpass', '.aws', '.ssh', '.git-credentials'].some(name => like.test(name));
}

/** Whether the name of a file says that it holds a key, wherever it lies. */
export function namesKey(path: string): boolean {
  const name = posix.basename(path);
  if (EXAMPLE.test(name)) return false;
  return KEY_FILE.test(name) || KEY_END.test(path) || (name.startsWith('.') && meets(name));
}
/** The names by which `fy` knows who speaks and which daemon it speaks to. */
export const STEERS =
  /^FY_(?:HOME|URL|APP_URL|PORT|TOKEN|CREDENTIAL|RUNTIME|SUB_FERRET|HELPER_SOCKET|DAEMON|RELAY|SESSION|AGENT)(?:_|$)/u;
/** Whether no build makes this file again, though git does not keep it. */
export const isPrecious = (path: string): boolean => namesKey(path) || DATABASE.test(path);

/** A pattern among the hidden folders of the home, or among the settings in there. */
function meetsHomeKeys(rest: string): boolean {
  const pieces = rest.split('/');
  const at = pieces.findIndex(piece => /[*?[]/u.test(piece));
  const before = pieces.slice(0, at).join('/');
  return at !== -1 && ((before === '' && rest.startsWith('.')) || before === '.config');
}

/** Whether reading this path may show a key. */
export function holdsKey(path: string, place: Place): boolean {
  if (SYSTEM_KEYS.test(path) || namesKey(path)) return true;
  if (within(path, place.home)) {
    const rest = path.slice(place.home.length + 1);
    if (HOME_KEYS.test(rest) || meetsHomeKeys(rest)) return true;
  }
  // Ferretry's own home holds the Vault and the ferrets' credentials. A ferret whose folder lies in it reads its folder.
  return ferretryOwn(path, place) && FERRETRY_KEYS.test(inFerretry(path, place));
}

/** Below Ferretry's own home: the Vault, everything of its door, and whatever its name calls a key. */
const FERRETRY_KEYS =
  /\/(?:vault|gate|logins?)(?:\/|$)|token|secret|credential|(?:^|[^a-z])(?:[a-z]*[-_.])?(?:api|private|signing|device)?keys?(?:$|[^a-z])/iu;
const inFerretry = (path: string, place: Place): string =>
  place.stateHome !== undefined && within(path, place.stateHome)
    ? path.slice(place.stateHome.length)
    : path.slice(place.home.length).replace(/^\/\.ferretry[^/]*/u, '');
/** Whether a look through all of this folder meets the person's keys: the home whole, or Ferretry's own whole. */
export const holdsEveryKey = (folder: string, place: Place): boolean =>
  [place.home, `${place.home}/.ferretry/state/gate`, `${place.stateHome ?? place.home}/state/gate`].some(each =>
    within(each, folder),
  );

const inStateHome = (path: string, place: Place): boolean =>
  (place.stateHome !== undefined && within(path, place.stateHome)) ||
  (within(path, place.home) && /^\.ferretry[^/]*(?:\/|$)/u.test(path.slice(place.home.length + 1)));
/** In Ferretry's own home, and not in a folder in there that was given to this ferret. */
const ferretryOwn = (path: string, place: Place): boolean =>
  inStateHome(path, place) && !inMine(path, place) && !(inStateHome(place.folder, place) && within(path, place.folder));

/** Why writing here asks, or nothing. */
export function writing(path: string, place: Place): Rule | undefined {
  if (HARMLESS_DEVICES.test(path) || path === place.transcript) return undefined;

  if (ferretryOwn(path, place)) return 'system';
  if (within(path, place.home)) {
    const rest = path.slice(place.home.length + 1);
    if (START_FILES.test(rest) || HOME_KEYS.test(rest)) return 'runs-later';
  }
  return own(path, place) ? undefined : 'write-outside';
}

/** Folders a build makes and a person never wrote in: removing one whole is ordinary. */
const MADE = new Set(
  'node_modules dist build out coverage target .next .nuxt .turbo .cache .parcel-cache .vite .svelte-kit .output __pycache__ .pytest_cache .mypy_cache .ruff_cache .tox .nyc_output .gradle .direnv tmp temp .tmp logs result playwright-report test-results storybook-static generated .eggs .venv venv'.split(
    ' ',
  ),
);

/** Whether the path is one of those folders, or lies in one, below `root`. */
export const isBuilt = (path: string, root: string): boolean =>
  within(path, root) &&
  path
    .slice(root.length + 1)
    .split('/')
    .some(piece => MADE.has(piece) || /^\.[\w-]*cache$/u.test(piece));

/** The folder for things thrown away that holds the path, when it is no part of the ferret's own work: everybody's things lie there. */
export const sharedFolder = (path: string, place: Place): string | undefined =>
  folderOf(path, place) === undefined && !inMine(path, place)
    ? place.scratch.find(folder => within(path, folder))
    : undefined;

/** What git leaves lying about when it is stopped, and lists of files made beside its own. */
const GIT_REST = /\/\.git\/(?:worktrees\/[^/]+\/)?(?:[\w.-]*index[\w.-]*|[\w./-]*\.lock)$/u;

/** Why removing this path asks by its text alone, or nothing. `whole`: with everything beneath it. */
export function removing(path: string, whole: boolean, place: Place): Rule | undefined {
  if (inMine(path, place) && !isScratchItself(path, place)) return undefined;
  if (holdsFolder(path, place)) return 'delete-many';
  if (!own(path, place)) return 'delete-outside';
  if (/\/\.git(?:\/|$)/u.test(path) && !GIT_REST.test(path)) return 'lose-work';
  const held = writing(path, place);
  if (held !== undefined) return held;
  // `rm -rf *` in the project itself, and `/tmp/*`, which is everybody's.
  const folder = posix.dirname(path);
  return whole && /^\*+$/u.test(posix.basename(path)) && holdsFolder(folder, place) && !isScratchItself(folder, place)
    ? 'delete-many'
    : undefined;
}
