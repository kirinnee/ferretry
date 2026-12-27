/**
 * THE NIX WAY OF GETTING TOOLS: the fixed table of which tool Nix carries, where each program comes from under each way, and the
 * two fixed shell texts of a press that goes by Nix: the ROOT text (look, lock, copy and check the installer, install, clean up,
 * the system manager for what Nix does not carry, or for everything when Nix is left out) and the PERSON text (programs into
 * Ferretry's own profile, no root). Pure: nothing is touched here. A request names a way and tool ids; nothing of it becomes text.
 *
 * Every call of Nix carries the switches for the new commands: an official Nix has `nix-command` and `flakes` OFF.
 */
import type { ToolFrom, ToolId, ToolManager, ToolSource } from '../../contract/index.ts';
import { TOOL_IDS } from '../../contract/index.ts';
import { type NixInstaller, nixpkgsAddress, pinFolder } from './nix-pin.ts';
import { preludeOf, recipeLinesOf } from './tool-recipes.ts';

/** The one set of switches every Nix call carries (an official Nix has the new commands off). */
export const NIX_SWITCHES = "--extra-experimental-features 'nix-command flakes'";

/** The nixpkgs attributes of the tools Nix carries. git is the SMALL build (gitMinimal): both in one profile clash. */
export const NIX_PACKAGES: Readonly<Partial<Record<ToolId, readonly string[]>>> = {
  tmux: ['tmux'],
  git: ['gitMinimal'],
  x11: ['xvfb', 'x11vnc'],
  fonts: ['liberation_ttf'],
  gh: ['gh'],
  jq: ['jq'],
};

/** Chrome stays Google's own; where Google has none, Chromium from Nix is OFFERED (never ticked by itself). */
export const NIX_CHROMIUM = ['chromium'] as const;
/** About how big, in megabytes: Chromium through our pin (measured 1450, 2900 with the pin: said as "about 2 GB"). */
export const NIX_CHROMIUM_MB = 2000;

export const nixCarries = (id: ToolId): boolean => NIX_PACKAGES[id] !== undefined;

/** The ids of `ids` that go through Nix, in the page's order. */
export const nixIdsOf = (ids: readonly ToolId[]): readonly ToolId[] =>
  TOOL_IDS.filter(id => ids.includes(id) && nixCarries(id));

/** Where a tool comes from under each way, for the words in its row. `undefined` for a way that does not carry it. */
export function fromOf(id: ToolId, system: ToolManager): ToolFrom {
  const hasSystem =
    (system === 'apt' || system === 'dnf' || system === 'brew') && recipeLinesOf(system, id) !== undefined;
  // Chrome is Google's own through apt or dnf; Homebrew's cask is its own word.
  const systemSource: ToolSource | undefined = !hasSystem
    ? undefined
    : id === 'chrome' && system !== 'brew'
      ? 'google'
      : (system as ToolSource);
  // Nix carries the small set; for Chrome the Nix way is Google's own too where the system has it, else Chromium from Nix (offered).
  const nix: ToolSource | undefined = nixCarries(id) ? 'nix' : id === 'chrome' ? (systemSource ?? 'nix') : undefined;
  return { ...(nix === undefined ? {} : { nix }), ...(systemSource === undefined ? {} : { system: systemSource }) };
}

// ─── the PERSON text ──────────────────────────────────────────────────────────────────────────────────────────────

const SAFE_PATH = /^\/[A-Za-z0-9._/-]+$/u;

/** The one sentence when Ferretry's home has a name our fixed text cannot hold: the Nix way is not offered. */
export const ODD_HOME =
  'The folder Ferretry lives in has a name Nix cannot use here, so the system’s own packages are used.';

/** The one sentence when this daemon's home is not the default folder: the Nix way is not offered (it would write into another's). */
export const HOME_ELSEWHERE =
  'This Ferretry keeps its files in a folder of its own, so the system’s own packages are used.';

/** Nix is already here but this Ferretry cannot use it for itself (another or odd home): no press, the Nix line by hand, never apt. */
export const NIX_BY_HAND =
  'Nix is already on this computer, but this Ferretry cannot install through it from its own folder. Run the Nix line yourself.';

/** A /nix is there, no Nix answers, and our note does not say we began it: no press by anyone; the system's own line is for the person. */
export const HALF_BY_HAND =
  'Nix is half installed on this computer, so nothing is installed for you here. The line below is yours to run if you want it.';

/** Whether a folder or file name can stand inside our fixed text (a home with a blank or an @ cannot: that is the system way). */
export const isPlainPath = (path: string): boolean => SAFE_PATH.test(path);

/** A folder or file we name inside text: absolute, plain characters only (it is ours, never a request's), single-quoted. */
export function quoted(path: string): string {
  if (!SAFE_PATH.test(path)) throw new Error('A path in the install text must be plain.');
  return `'${path}'`;
}

const NIX_BIN = '/nix/var/nix/profiles/default/bin';

/**
 * THE ONE SEARCH PATH for Nix: the look at the computer and the person text use this very constant (the person's own profile, the
 * default one of a multi-user Nix, and NixOS's system folder). "install" is the word that works in every Nix: from 2.30 it is an alias of "add".
 */
export const NIX_SEARCH_PATH = `$HOME/.nix-profile/bin:${NIX_BIN}:/run/current-system/sw/bin`;

/** The profile of this pin: a link a `nix profile install --profile` makes; `now` will name it. */
export const profileOf = (dataHome: string): string => `${dataHome}/nix/${pinFolder()}/profile`;

/** What each carried tool must answer before the link is switched. */
const ANSWERS: Readonly<Record<string, string>> = {
  tmux: '"$P/bin/tmux" -V',
  git: '"$P/bin/git" --version',
  gh: '"$P/bin/gh" --version',
  jq: '"$P/bin/jq" --version',
  x11: '[ -x "$P/bin/Xvfb" ] && [ -x "$P/bin/x11vnc" ]',
  fonts: '[ -d "$P/share/fonts" ]',
};

/** Nothing is ever built from source (only programs the cache has): without the cache a program fails at once instead of building for hours. */
export const NIX_FETCH_ONLY = '--max-jobs 0';

/** The longest ONE program may take, in seconds (a slow line is generous; a cache that cannot be reached is ended here). */
export const NIX_PROGRAM_LIMIT_SECONDS = 1200;

const nixAdd = (attrs: readonly string[]): string =>
  `nix ${NIX_SWITCHES} profile install ${NIX_FETCH_ONLY} --profile "$P" ${attrs.map(a => `'${nixpkgsAddress()}#${a}'`).join(' ')}`;

/** The shell lines of one tool through Nix, exactly as run and as shown ("What runs"). */
export function nixLinesOf(id: ToolId): readonly string[] | undefined {
  const attrs = NIX_PACKAGES[id];
  // twice: the FIRST call unpacks a big archive with many threads and broke under a low task limit; one more try cures it.
  return attrs === undefined ? undefined : [`one ${id} twice ${nixAdd(attrs)}`];
}

/**
 * The person text: no root. tmux first and alone, the rest after it; then each program is asked, and `@@built` says every one
 * answered (the daemon then switches the link). A program already there is never added a second time (the daemon leaves it out).
 */
export function personScriptFor(
  dataHome: string,
  ids: readonly ToolId[],
  limitSeconds: number = NIX_PROGRAM_LIMIT_SECONDS,
): string | undefined {
  const wanted = nixIdsOf(ids);
  if (wanted.length === 0) return undefined;
  const first = wanted.filter(id => id === 'tmux');
  const rest = wanted.filter(id => id !== 'tmux');
  const profile = profileOf(dataHome);
  const lines = [
    'exec </dev/null',
    "trap '' PIPE",
    "echo '@@begin'",
    // The same constant the look uses (a Nix for one person only and NixOS are found here as well).
    `export LC_ALL=C PATH="${NIX_SEARCH_PATH}:/usr/bin:/bin"`,
    `P=${quoted(profile)}`,
    GUARDED_MKDIR,
    `mk ${quoted(dataHome)} ${quoted(`${dataHome}/nix`)} ${quoted(`${dataHome}/nix/${pinFolder()}`)} || { echo '@@nix left-out folder'; echo '@@end'; exit 0; }`,
    // A limit around each program (the whole group of the call ends with it). No `timeout` program (a Mac): no limit here, said in the doc.
    'TO=; command -v timeout >/dev/null 2>&1 && TO=timeout; TIMEDOUT=0; GIVEUP=0',
    `lim() { if [ -n "$TO" ]; then timeout -k 10 ${Math.max(1, Math.floor(limitSeconds))} "$@"; else "$@"; fi; }`,
    // A run that hit the limit is NOT tried a second time (exit 124/137); only a quick failure is.
    'twice() { lim "$@"; r=$?; [ $r -eq 0 ] && return 0; if [ $r -eq 124 ] || [ $r -eq 137 ]; then TIMEDOUT=1; return 1; fi; lim "$@"; r=$?; if [ $r -eq 124 ] || [ $r -eq 137 ]; then TIMEDOUT=1; fi; return $r; }',
    // After one program timed out the rest are named at once, never waited for one by one.
    'one() { id=$1; shift; echo "@@start $id"; if [ "$GIVEUP" = 1 ]; then echo "@@timeout $id"; echo "@@failed $id"; return; fi; TIMEDOUT=0; if "$@" >/dev/null 2>&1; then echo "@@ok $id"; else if [ "$TIMEDOUT" = 1 ]; then GIVEUP=1; echo "@@timeout $id"; fi; echo "@@failed $id"; fi; }',
    ...[...first, ...rest].flatMap(id => nixLinesOf(id) ?? []),
    ...wanted.map(id => `( ${ANSWERS[id] ?? 'false'} ) >/dev/null 2>&1 && echo '@@answers ${id}'`),
    "echo '@@built'",
    "echo '@@end'",
  ];
  return `${lines.join('\n')}\n`;
}

// ─── the ROOT text ────────────────────────────────────────────────────────────────────────────────────────────────

/** The one reason word the root text prints with `@@nix left-out`; the daemon maps each to ONE fixed sentence of ours. */
export const NIX_LEFT_OUT_WORDS = ['there', 'nixos', 'systemd', 'sha', 'installer', 'half', 'folder'] as const;

/**
 * THE GUARDED FOLDERS of our own (`~/.local/share/ferretry/nix`): each is made by the PERSON with mode 700, and one that is a link, not a folder or not
 * ours means Nix is not usable here (never a repair, never a follow into somebody else's place). `mk` takes the folders from the outside in.
 */
export const GUARDED_MKDIR = [
  // safe FOLDER: yes ONLY when everything is so, and "could not look" is NO (every find must end well; both finds know -perm -MODE):
  // a folder of the person's, not writable for others, not writable for the group, except the person's OWN group (the first group, named like
  // the person, with nobody else in it: Ubuntu makes one per person and folders come out 775). Never a chmod.
  'safe() { f="$1"; [ -d "$f" ] && [ ! -L "$f" ] && [ -O "$f" ] || return 1; o=$(find "$f" -maxdepth 0 -perm -002) || return 1; [ -z "$o" ] || return 1; ',
  'w=$(find "$f" -maxdepth 0 -perm -020) || return 1; [ -z "$w" ] && return 0; ',
  'g=$(id -gn) || return 1; u=$(id -un) || return 1; [ "$g" = "$u" ] || return 1; x=$(find "$f" -maxdepth 0 ! -group "$g") || return 1; [ -z "$x" ] || return 1; ',
  'm=$(getent group "$g") || return 1; m=${m##*:}; [ -z "$m" ] || [ "$m" = "$u" ]; }; ',
  // mk FOLDER...: the place above the first folder is made private if missing (umask 077) and may be a link, but where it REALLY leads must be safe;
  // each own folder must not be a link, and one that is there already must be safe too; a missing one is made 700. Right before every press.
  'mk() { p=$(dirname "$1"); (umask 077; mkdir -p "$p") 2>/dev/null; r=$(cd -P "$p" 2>/dev/null && pwd -P) || return 4; safe "$r" || return 4; ',
  'for d in "$@"; do [ -L "$d" ] && return 4; if [ -e "$d" ]; then safe "$d" || return 4; else mkdir -m 700 "$d" || return 4; fi; done; }',
].join('');

export type NixLeftOutWord = (typeof NIX_LEFT_OUT_WORDS)[number];

export interface RootNixInput {
  readonly manager: 'apt' | 'dnf';
  /** Every tool the press wants through root (all of them when Nix is left out; the rest when it works). */
  readonly ids: readonly ToolId[];
  /** True: try Nix first for `nixIdsOf(ids)`; false: the system manager only. */
  readonly nix: boolean;
  /** The installer the DAEMON downloaded as the person: root copies it, checks it there, runs the copy. */
  readonly downloaded: string;
  /** The installer of THIS computer's system (the one the daemon downloaded): there is no default. */
  readonly installer: NixInstaller;
}

const idLines = (manager: 'apt' | 'dnf', ids: readonly ToolId[]): readonly string[] =>
  TOOL_IDS.filter(id => ids.includes(id)).flatMap(id => recipeLinesOf(manager, id) ?? []);

/** The Nix block of the root text. root LOOKS ITSELF first; /nix there at the start = no installer, no uninstall, no deletion. */
function nixBlock(file: string, installer: NixInstaller): readonly string[] {
  const src = quoted(file);
  return [
    'nixok=',
    'nixgo() {',
    '  d=$(mktemp -d /var/lib/ferretry/nix.XXXXXX) || { echo "@@nix left-out sha"; return; }',
    '  chmod 700 "$d"',
    '  f=$d/installer',
    // An ordinary file, no link, at most the known number of bytes; bytes AND sha256 are checked on OUR copy, which is what runs.
    `  if [ -f ${src} ] && [ ! -L ${src} ] && timeout 60 head -c ${installer.bytes + 1} <${src} >"$f" 2>/dev/null && [ "$(wc -c <"$f")" -eq ${installer.bytes} ] && [ "$(sha256sum "$f" | cut -d' ' -f1)" = ${installer.sha256} ]; then :; else echo "@@nix left-out sha"; rm -rf "$d"; return; fi`,
    '  chmod 700 "$f"',
    // /nix once more, right before the installer: a person who started their own install while we copied wins, and we touch nothing.
    '  if [ -e /nix ] || [ -L /nix ]; then echo "@@nix left-out there"; rm -rf "$d"; return; fi',
    // No trusted-users and no extra settings: a trusted user of Nix is as good as root.
    '  if "$f" install linux --no-confirm </dev/null >/dev/null 2>&1 || "$f" install linux --no-confirm </dev/null >/dev/null 2>&1; then',
    `    if [ -x ${NIX_BIN}/nix ]; then nixok=1; echo "@@nix ready"; else echo "@@nix left-out installer"; fi`,
    '  else',
    '    echo "@@nix left-out installer"',
    // Cleaned ONLY because THIS run saw no /nix at its start (we are in this function only then).
    '    if [ -e /nix/receipt.json ]; then',
    '      "$f" uninstall --no-confirm </dev/null >/dev/null 2>&1',
    '    elif [ -d /nix ] && [ ! -L /nix ] && [ ! -e /nix/var/nix/db/db.sqlite ] && [ "$(awk \'$5=="/nix"||index($5,"/nix/")==1{m=1} END{print m?"m":"c"}\' /proc/self/mountinfo 2>/dev/null)" = c ]; then',
    '      rm -rf --one-file-system /nix',
    '    fi',
    '  fi',
    '  rm -rf "$d"',
    '}',
    'if [ -e /nix ] || [ -L /nix ]; then echo "@@nix left-out there"',
    'elif [ -e /etc/NIXOS ]; then echo "@@nix left-out nixos"',
    'elif [ ! -d /run/systemd/system ]; then echo "@@nix left-out systemd"',
    'else nixgo; fi',
  ];
}

/** The fixed lines of the root part for "What runs": before the tools' own lines and after them. */
export function rootTextOf(
  manager: 'apt' | 'dnf',
  downloaded: string,
  installer: NixInstaller,
): { readonly prelude: readonly string[]; readonly end: readonly string[] } {
  return {
    prelude: [...preludeOf(manager), ...nixBlock(downloaded, installer)],
    end: ["echo '@@end'"],
  };
}

/** The root text of a press: prelude with the lock, then (Nix first when asked) the system manager's lines. `undefined`: nothing to run as root. */
export function rootScriptFor(input: RootNixInput): string | undefined {
  const { manager, ids } = input;
  if (ids.length === 0) return undefined;
  const carried = input.nix ? nixIdsOf(ids) : [];
  const { installer } = input;
  const all = idLines(manager, ids);
  const lines =
    carried.length === 0
      ? [...preludeOf(manager), ...all, "echo '@@end'"]
      : [
          ...preludeOf(manager),
          ...nixBlock(input.downloaded, installer),
          'if [ -n "$nixok" ]; then',
          ':',
          ...idLines(
            manager,
            ids.filter(id => !carried.includes(id)),
          ),
          'else',
          ...all,
          'fi',
          "echo '@@end'",
        ];
  return `${lines.join('\n')}\n`;
}
