/**
 * THE INSTALL JOB OVER THE KERNEL'S SPAWN PORT: what `sudo` and the user id say, and the one child an install press starts.
 * The child is SEALED (it inherits only the nine names a child may), has `LC_ALL=C` and its stdin closed at once. Nothing of a
 * request reaches here: the caller hands in the program and the arguments the fixed recipe table made.
 */
import { hostname } from 'node:os';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { hours, seconds } from '@ferretry/std';
import type { ToolState } from '../../contract/index.ts';
import type { InstallChild } from '../lib/tools-install.ts';
import { ID_FILE, type Privilege, SUDO_FILE } from '../lib/tools-read.ts';

const LOCALE = { LC_ALL: 'C' } as const;

/** Where a Linux machine keeps fonts, below / and below the user's home; NixOS lists its own in fontconfig's folder instead. */
const FONT_FOLDERS = ['/usr/share/fonts', '/usr/local/share/fonts', '/run/current-system/sw/share/X11/fonts'] as const;
const HOME_FONT_FOLDERS = ['.local/share/fonts', '.fonts'] as const;
const FONTCONFIG_FOLDER = '/etc/fonts/conf.d';

/**
 * Whether any font file is there: `yes` or `no`, and exit 3 when it cannot look. Fixed text; the folders are its ARGUMENTS (the
 * fontconfig folder first), never part of it. `-L`: Nix's fonts are links into its store.
 */
const FONTS_SCRIPT = [
  'command -v find >/dev/null 2>&1 || exit 3',
  'conf=$1; shift',
  'grep -qs \'<dir>/nix/store/\' "$conf"/*.conf && { echo yes; exit 0; }',
  'for folder in "$@"; do',
  '  [ -d "$folder" ] || continue',
  "  [ -n \"$(find -L \"$folder\" -type f \\( -iname '*.ttf' -o -iname '*.otf' -o -iname '*.ttc' \\) 2>/dev/null | head -n 1)\" ] && { echo yes; exit 0; }",
  'done',
  'echo no',
].join('\n');

export interface ToolsSystemDeps {
  readonly spawn: Pick<SpawnPort, 'run' | 'start'>;
  /** The owner's home folder, for the fonts kept there. */
  readonly home: () => string;
  /** For tests only: the files started for `id` and `sudo` (default the fixed `/usr/bin` files; never a setting or a variable). */
  readonly files?: { readonly id?: string; readonly sudo?: string };
}

export function toolsSystem(deps: ToolsSystemDeps): {
  readonly privilege: () => Promise<Privilege>;
  readonly start: (program: string, args: readonly string[], stdin?: Uint8Array) => InstallChild;
  readonly who: () => Promise<{ readonly computer: string; readonly user?: string }>;
  readonly fonts: () => Promise<ToolState>;
} {
  const idFile = deps.files?.id ?? ID_FILE;
  const sudoFile = deps.files?.sudo ?? SUDO_FILE;
  return {
    // The account name is ASKED of the system (`id -un`, as `id -u` is): the runtime's own `userInfo()` only repeats the USER variable and
    // says "unknown" when it is not set. No answer: no name at all (the page then says "your password", never a made-up name).
    who: async () => {
      let user = '';
      try {
        const asked = await deps.spawn.run(idFile, ['-un'], { timeout: seconds(5), sealed: true, env: LOCALE });
        user = asked.exitCode === 0 ? asked.stdout.trim() : '';
      } catch {
        // the system gave no name: said by saying nothing of it
      }
      return { computer: hostname() || 'this computer', ...(user === '' ? {} : { user }) };
    },
    privilege: async () => {
      try {
        const id = await deps.spawn.run(idFile, ['-u'], { timeout: seconds(5), sealed: true, env: LOCALE });
        if (id.exitCode === 0 && id.stdout.trim() === '0') return 'root';
        // `-k` ignores any remembered password, `-n` never asks: exit 0 means sudo needs no password at all.
        const sudo = await deps.spawn.run(sudoFile, ['-n', '-k', 'true'], {
          timeout: seconds(10),
          sealed: true,
          env: LOCALE,
          discardOutput: true,
        });
        return sudo.exitCode === 0 ? 'free' : sudo.exitCode === 1 ? 'asks' : 'unknown';
      } catch {
        return 'unknown';
      }
    },
    fonts: async () => {
      const folders = [...FONT_FOLDERS, ...HOME_FONT_FOLDERS.map(folder => `${deps.home()}/${folder}`)];
      const looked = await deps.spawn.run('sh', ['-c', FONTS_SCRIPT, 'fonts', FONTCONFIG_FOLDER, ...folders], {
        timeout: seconds(10),
        sealed: true,
        env: LOCALE,
      });
      const said = looked.exitCode === 0 ? looked.stdout.trim() : '';
      return said === 'yes' ? 'present' : said === 'no' ? 'missing' : 'unknown';
    },
    // A safety stop after two hours for a package manager that hangs for good; root work that is only slow is never cut earlier.
    start: (program, args, stdin) =>
      deps.spawn.start(program, args, { sealed: true, env: LOCALE, stdin: stdin ?? '', timeout: hours(2) }),
  };
}
