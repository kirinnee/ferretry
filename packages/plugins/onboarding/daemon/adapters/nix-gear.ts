/**
 * THE NIX WAY OVER THE KERNEL'S PORTS: what this computer says about Nix (a fixed look; nothing of ours runs as root), the installer
 * downloaded AS THE PERSON, the link `~/.local/share/ferretry/nix/now` switched by a new link and a rename, the fonts link and our own note.
 * Every act is a fixed text with the paths as ARGUMENTS; nothing of a request reaches here.
 */
import type { FetchPort, PathsPort, SpawnPort, StatePort } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { EMPTY_NIX_NOTE, ONBOARDING_NIX, type NixNote, type ToolWay } from '../../contract/index.ts';
import type { NixProbe } from '../lib/nix-look.ts';
import { NIX_INSTALLERS, type NixInstaller, NIX_VERSION, nixSystemOf, pinFolder } from '../lib/nix-pin.ts';
import { GUARDED_MKDIR, NIX_SEARCH_PATH, NIX_SWITCHES } from '../lib/nix-recipes.ts';

const LOCALE = { LC_ALL: 'C' } as const;

/**
 * The look: which of /nix, /etc/NIXOS and /run/systemd/system exist, the free kilobytes where /nix would go, and what a Nix answers AS THE
 * PERSON (with the switches an official Nix needs: it has the new commands off). Fixed text, no argument.
 */
const LOOK_SCRIPT = [
  `export PATH="${NIX_SEARCH_PATH}:$PATH"`,
  'if [ -e /nix ] || [ -L /nix ]; then echo nixdir; fi',
  '[ -e /etc/NIXOS ] && echo nixos',
  '[ -d /run/systemd/system ] && echo systemd',
  'echo "arch $(uname -m)"',
  'echo "free $(df -Pk / 2>/dev/null | awk \'NR==2{print $4}\')"',
  `v=$(nix ${NIX_SWITCHES} --version 2>/dev/null) && echo "nix $v"`,
  'true',
].join('\n');

/** Switches a link by a NEW link beside it and a rename (GNU mv takes -T; a Mac's takes -h): arguments are the profile and the link. */
export const LINK_SCRIPT = [
  'set -e',
  'profile=$1; now=$2',
  'mkdir -p "$(dirname "$now")"',
  'rm -f "$now.new"',
  // A new pin makes a new profile that holds only what was asked: the link moves only when nothing the old one had is missing.
  'if [ -d "$now/bin" ]; then for f in "$now"/bin/*; do [ -e "$f" ] || continue; [ -e "$profile/bin/${f##*/}" ] || exit 3; done; fi',
  'ln -s "$profile" "$now.new"',
  'mv -fT "$now.new" "$now" 2>/dev/null || mv -fh "$now.new" "$now"',
  // THE WAY BACK: a build that does not know the Nix folders looks in ~/.local/bin. One link per program the first ferret needs (tmux, git), each
  // only when that program is found nowhere and nothing has that name; they go away with Nix. A program that lives inside $now does not count
  // as found: the daemon's own path names it, an older build's does not.
  'for p in tmux git; do',
  '  t=$(command -v "$p" 2>/dev/null || true)',
  '  case "$t" in "$now"/*) t="" ;; esac',
  '  if [ -z "$t" ] && [ ! -e "$HOME/.local/bin/$p" ] && [ ! -L "$HOME/.local/bin/$p" ] && [ -x "$now/bin/$p" ]; then',
  '    mkdir -p "$HOME/.local/bin" && ln -s "$now/bin/$p" "$HOME/.local/bin/$p"',
  '  fi',
  'done',
].join('\n');

/** The fonts of the profile, through `now`: a link in the person's own fonts folder. */
const FONTS_SCRIPT = [
  'set -e',
  'now=$1; folder=$2',
  'mkdir -p "$folder"',
  'ln -sfn "$now/share/fonts" "$folder/nix"',
].join('\n');

/** Writes the downloaded bytes (stdin) into a file of our own, mode 0600, in a folder of our own. Arguments: folder, file name. */
const WRITE_SCRIPT = [
  'set -e',
  'umask 077',
  GUARDED_MKDIR,
  'mk "$(dirname "$(dirname "$1")")" "$(dirname "$1")" "$1"',
  'cat > "$1/$2"',
].join('\n');

export interface NixGearDeps {
  readonly spawn: Pick<SpawnPort, 'run'>;
  readonly paths: Pick<PathsPort, 'stateHomeHolding'>;
  readonly fetch: Pick<FetchPort, 'request'>;
  readonly state: StatePort;
  readonly platform: string;
  readonly home: () => string;
  readonly now: () => string;
}

/** The CPU the installer table names, from `uname -m`. */
const archOf = (word: string | undefined): string =>
  word === 'x86_64' || word === 'amd64'
    ? 'x64'
    : word === 'aarch64' || word === 'arm64'
      ? 'arm64'
      : (word ?? 'unknown');

export function nixGear(deps: NixGearDeps) {
  /**
   * Where the Nix profile and its `now` link live: `~/.local/share/ferretry`, OUTSIDE the Ferretry home. Programs are no data, and the home
   * is the folder that is copied and swapped when a person goes back to an older build: a link inside it would die there. Given ONLY when this
   * daemon's home is the default folder: the kernel is asked whether `~/.ferretry` is the state home
   * (`stateHomeHolding` names the configured home for a path inside it). Anything else, or a throw: `undefined`, and the Nix way is not
   * offered (a second Ferretry on a computer must never write into the folder of another). A kernel fact for a home elsewhere comes later.
   */
  const dataHome = async (): Promise<string | undefined> => {
    const standard = `${deps.home()}/.ferretry`;
    try {
      return (await deps.paths.stateHomeHolding(standard)) === standard
        ? `${deps.home()}/.local/share/ferretry`
        : undefined;
    } catch {
      return undefined;
    }
  };
  const base = async (): Promise<string | undefined> => {
    const home = await dataHome();
    return home === undefined ? undefined : `${home}/nix`;
  };
  /** The installer of THIS computer's system, and where its file goes. */
  const target = async (): Promise<{ readonly path: string; readonly installer: NixInstaller } | undefined> => {
    const system = nixSystemOf(deps.platform, await arch());
    if (system === undefined) return undefined;
    const installer = NIX_INSTALLERS[system];
    const root = await base();
    return root === undefined ? undefined : { path: `${root}/download/${installer.file}`, installer };
  };
  const arch = async (): Promise<string> => {
    try {
      const ran = await deps.spawn.run('uname', ['-m'], { timeout: seconds(5), sealed: true, env: LOCALE });
      return archOf(ran.exitCode === 0 ? ran.stdout.trim() : undefined);
    } catch {
      return 'unknown';
    }
  };
  const readNote = async (): Promise<NixNote> => {
    const read = await deps.state.read(ONBOARDING_NIX);
    return read.ok && read.value !== undefined ? read.value : EMPTY_NIX_NOTE;
  };
  return {
    /** What was seen, as a probe for `lookAtNix` (the caller adds whether Chrome is missing). */
    probe: async (chromeMissing: boolean): Promise<NixProbe> => {
      const note = await readNote();
      let out = '';
      try {
        const ran = await deps.spawn.run('sh', ['-c', LOOK_SCRIPT], {
          timeout: seconds(15),
          sealed: true,
          env: LOCALE,
        });
        out = ran.exitCode === 0 ? ran.stdout : '';
      } catch {
        out = '';
      }
      const has = (word: string): boolean => out.split('\n').some(line => line.trim() === word);
      const free = out
        .split('\n')
        .find(line => line.startsWith('free '))
        ?.slice(5)
        .trim();
      const answers = out
        .split('\n')
        .find(line => line.startsWith('nix '))
        ?.split(' ')
        .pop();
      const kb = free === undefined || free === '' ? undefined : Number(free);
      return {
        platform: deps.platform,
        arch: archOf(
          out
            .split('\n')
            .find(line => line.startsWith('arch '))
            ?.slice(5)
            .trim(),
        ),
        systemd: has('systemd'),
        nixos: has('nixos'),
        nixDir: has('nixdir'),
        nixAnswers: answers === undefined || answers === '' ? undefined : answers,
        note: note.installed?.state,
        freeBytes: kb === undefined || !Number.isFinite(kb) ? undefined : kb * 1024,
        chromeMissing,
        chosen: note.chosen,
      };
    },
    /** Where the installer file goes and which installer it is (for the text "What runs" shows); `undefined` where there is none. */
    target,
    dataHome,
    /** The downloaded installer is taken away when the root run is over. */
    cleanup: async (): Promise<void> => {
      const where = await target();
      if (where === undefined) return;
      await deps.spawn.run('sh', ['-c', 'rm -f -- "$1"', 'rm', where.path], {
        timeout: seconds(15),
        sealed: true,
        env: LOCALE,
        discardOutput: true,
      });
    },
    /** Whether our own folders can be made (or are there) the safe way, as the person; asked right before a press. */
    folderOk: async (): Promise<boolean> => {
      try {
        const root = await base();
        if (root === undefined) return false;
        const ran = await deps.spawn.run(
          'sh',
          ['-c', `${GUARDED_MKDIR}\nmk "$1" "$2"`, 'folders', root.slice(0, -'/nix'.length), root],
          { timeout: seconds(10), sealed: true, env: LOCALE, discardOutput: true },
        );
        return ran.exitCode === 0;
      } catch {
        return false;
      }
    },
    /** The person's choice (the tick box). */
    choose: async (way: ToolWay): Promise<void> => {
      await deps.state.update(ONBOARDING_NIX, (current: NixNote | undefined) => ({
        ...(current ?? EMPTY_NIX_NOTE),
        chosen: way,
      }));
    },
    note: async (state: 'began' | 'done'): Promise<void> => {
      await deps.state.update(ONBOARDING_NIX, (current: NixNote | undefined) => ({
        ...(current ?? EMPTY_NIX_NOTE),
        installed: { at: deps.now() as never, version: NIX_VERSION, state },
      }));
    },
    /** Downloads the pinned installer as the person into a folder of Ferretry's own; the file's path, or `undefined`. */
    download: async (): Promise<{ readonly path: string; readonly installer: NixInstaller } | undefined> => {
      const where = await target();
      if (where === undefined) return undefined;
      const { installer } = where;
      // A file that is already there with the known size (a press before that never reached root) is not downloaded again.
      try {
        const have = await deps.spawn.run(
          'sh',
          ['-c', '[ "$(wc -c < "$1" 2>/dev/null || echo 0)" -eq "$2" ]', 'have', where.path, String(installer.bytes)],
          {
            timeout: seconds(10),
            sealed: true,
            env: LOCALE,
            discardOutput: true,
          },
        );
        if (have.exitCode === 0) return where;
      } catch {
        // asked for again below
      }
      try {
        const response = await deps.fetch.request(installer.url);
        if (!response.ok) return undefined;
        const bytes = new Uint8Array(await response.arrayBuffer());
        // The size is known: a different number of bytes is not the file (root checks the sha256 on its OWN copy as well).
        if (bytes.byteLength !== installer.bytes) return undefined;
        const root = await base();
        if (root === undefined) return undefined;
        const folder = `${root}/download`;
        const wrote = await deps.spawn.run('sh', ['-c', WRITE_SCRIPT, 'write', folder, installer.file], {
          timeout: seconds(120),
          sealed: true,
          env: LOCALE,
          stdin: bytes,
          discardOutput: true,
        });
        return wrote.exitCode === 0 ? where : undefined;
      } catch {
        return undefined;
      }
    },
    /** `moved`; `lost` (the old profile had a program the new one lacks: the link stays); `failed`. */
    switchLink: async (): Promise<'moved' | 'lost' | 'failed'> => {
      try {
        const root = await base();
        if (root === undefined) return 'failed';
        const ran = await deps.spawn.run(
          'sh',
          ['-c', LINK_SCRIPT, 'link', `${root}/${pinFolder()}/profile`, `${root}/now`],
          { timeout: seconds(15), sealed: true, env: LOCALE, discardOutput: true },
        );
        return ran.exitCode === 0 ? 'moved' : ran.exitCode === 3 ? 'lost' : 'failed';
      } catch {
        return 'failed';
      }
    },
    fontsLink: async (): Promise<void> => {
      const root = await base();
      if (root === undefined) return;
      await deps.spawn.run('sh', ['-c', FONTS_SCRIPT, 'fonts', `${root}/now`, `${deps.home()}/.local/share/fonts`], {
        timeout: seconds(15),
        sealed: true,
        env: LOCALE,
        discardOutput: true,
      });
    },
  };
}
