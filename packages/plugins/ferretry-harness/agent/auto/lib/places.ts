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
  /** The folders for things thrown away; the first is where `mktemp` makes its own. */
  readonly scratch: readonly string[];
  /** The one file in Ferretry's home a ferret is told to edit (free mode's transcript), when it has one. */
  readonly transcript?: string | undefined;
}

/** Stands in a text for what only the running shell knows. No path holds it. */
export const UNKNOWN = '\u{E000}';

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
const folderOf = (path: string, place: Place): string | undefined =>
  [place.folder, ...(place.folders ?? [])].find(folder => within(path, folder));

/** In the ferret's folder, or in a folder for things thrown away. */
export const own = (path: string, place: Place): boolean =>
  folderOf(path, place) !== undefined || place.scratch.some(folder => within(path, folder));

/** The folder itself, or one that holds it. */
export const holdsFolder = (path: string, place: Place): boolean =>
  [place.folder, ...(place.folders ?? []), ...place.scratch].some(folder => within(folder, path));

/** What a shell, git or the desktop reads and runs by itself, relative to the home. */
const START_FILES =
  /^(?:\.(?:bash_?(?:rc|profile|login|logout|aliases)|profile|z(?:shrc|shenv|profile|login|logout)|kshrc|cshrc|tcshrc|login|inputrc|gitconfig|xinitrc|xprofile|xsession|vimrc|envrc)|\.config\/(?:fish|zsh|git|systemd|autostart|environment\.d|direnv|home-manager|nix|nixpkgs|nvim)(?:\/.*)?|\.local\/bin\/.*|bin\/.*|Library\/Launch(?:Agents|Daemons)(?:\/.*)?|\.oh-my-zsh(?:\/.*)?|\.(?:claude|codex|cursor|gemini)(?:\/.*)?)$/u;

/** What holds a sign-in, relative to the home. */
const HOME_KEYS =
  /^(?:\.(?:ssh|aws|gnupg|azure|kube|password-store|secrets?|oci|databricks|terraform\.d|m2|gem|cargo\/credentials.*)|\.config\/(?:gh|gcloud|glab-cli|hub|op|sops|rclone|doctl|stripe|configstore)|\.docker\/config\.json|\.(?:netrc|pgpass|pypirc|npmrc|my\.cnf|git-credentials|s3cfg|boto|vault-token|bash_history|zsh_history|python_history|node_repl_history)|\.local\/share\/(?:keyrings|kwalletd)|Library\/Keychains|\.(?:claude|codex|gemini)\/(?:\.credentials\.json|auth\.json|oauth_creds\.json))(?:\/.*)?$/u;

/** A file that holds a key, by its own name, wherever it lies. An example file holds none. */
const KEY_FILE =
  /^(?:\.env(?:\..+|\*|\?)?|\.envrc\.local|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|.*\.(?:pem|p12|pfx|jks|keystore|kdbx|ppk)|\.?credentials(?:\.json)?|\.secrets?|\.netrc|\.pgpass|\.git-credentials|service-account.*\.json|auth\.json)$/iu;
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

/** Whether reading this path may show a key. */
export function holdsKey(path: string, place: Place): boolean {
  if (SYSTEM_KEYS.test(path)) return true;
  const name = posix.basename(path);
  if (KEY_FILE.test(name) && !EXAMPLE.test(name)) return true;
  if (name.startsWith('.') && meets(name)) return true;
  if (within(path, place.home) && HOME_KEYS.test(path.slice(place.home.length + 1))) return true;
  // Ferretry's own home holds the Vault and the ferrets' credentials. A ferret whose folder lies in it reads its folder.
  return ferretryOwn(path, place) && /\/(?:vault|secrets?|credentials?|logins?|tokens?)(?:\/|$)/u.test(path);
}

const inStateHome = (path: string, place: Place): boolean =>
  (place.stateHome !== undefined && within(path, place.stateHome)) ||
  (within(path, place.home) && /^\.ferretry[^/]*(?:\/|$)/u.test(path.slice(place.home.length + 1)));
/** In Ferretry's own home, and not in a folder in there that was given to this ferret. */
const ferretryOwn = (path: string, place: Place): boolean =>
  inStateHome(path, place) && !(inStateHome(place.folder, place) && within(path, place.folder));

/** Where a git repository keeps what git runs by itself: its hooks and its own settings, or the word where those lie. */
const GIT_OWN = /\/\.git(?:$|\/(?:hooks(?:\/|$)|config(?:$|\.)|info\/attributes$|modules\/.*\/(?:hooks|config)))/u;

/** Why writing here asks, or nothing. */
export function writing(path: string, place: Place): Rule | undefined {
  if (HARMLESS_DEVICES.test(path) || path === place.transcript) return undefined;
  if (GIT_OWN.test(path)) return 'runs-later';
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

/** Whether the path is one of those folders, or lies in one, below the ferret's folder. */
const madeByBuild = (path: string, place: Place): boolean => {
  const folder = folderOf(path, place);
  return (
    folder !== undefined &&
    path
      .slice(folder.length + 1)
      .split('/')
      .some(piece => MADE.has(piece))
  );
};

/** Why removing this path asks, or nothing. `whole`: with everything beneath it. */
export function removing(path: string, whole: boolean, place: Place): Rule | undefined {
  if (holdsFolder(path, place)) return 'delete-many';
  if (!own(path, place)) return 'delete-outside';
  if (/\/\.git(?:\/|$)/u.test(path)) return 'lose-work';
  const held = writing(path, place);
  if (held !== undefined) return held;
  const thrownAway = place.scratch.some(folder => within(path, folder)) && folderOf(path, place) === undefined;
  if (thrownAway || madeByBuild(path, place)) {
    // `/tmp/*` is everybody's.
    return /^\*+$/u.test(posix.basename(path)) && place.scratch.includes(posix.dirname(path))
      ? 'delete-many'
      : undefined;
  }
  return whole || path.includes('*') || path.includes('?') || path.includes(UNKNOWN) ? 'delete-many' : undefined;
}
