/**
 * THE INSTALL JOB OVER THE KERNEL'S SPAWN PORT: what `sudo` and the user id say, and the one child an install press starts.
 * The child is SEALED (it inherits only the nine names a child may), has `LC_ALL=C` and its stdin closed at once. Nothing of a
 * request reaches here: the caller hands in the program and the arguments the fixed recipe table made.
 */
import { hostname, userInfo } from 'node:os';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { hours, seconds } from '@ferretry/std';
import type { ToolState } from '../../contract/index.ts';
import type { InstallChild } from '../lib/tools-install.ts';
import type { Privilege } from '../lib/tools-read.ts';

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
  /** The name of the account the daemon runs as (default: the system's answer, which throws for an account with no entry). */
  readonly user?: () => string;
}

export function toolsSystem(deps: ToolsSystemDeps): {
  readonly privilege: () => Promise<Privilege>;
  readonly start: (program: string, args: readonly string[], stdin?: Uint8Array) => InstallChild;
  readonly who: () => { readonly computer: string; readonly user: string };
  readonly fonts: () => Promise<ToolState>;
} {
  return {
    who: () => {
      let user = '';
      try {
        user = (deps.user ?? (() => userInfo().username))();
      } catch {
        // an account the system cannot name: the field says so by saying nothing of the user
      }
      return { computer: hostname() || 'this computer', user: user || 'this user' };
    },
    privilege: async () => {
      try {
        const id = await deps.spawn.run('id', ['-u'], { timeout: seconds(5), sealed: true, env: LOCALE });
        if (id.exitCode === 0 && id.stdout.trim() === '0') return 'root';
        // `-k` ignores any remembered password, `-n` never asks: exit 0 means sudo needs no password at all.
        const sudo = await deps.spawn.run('sudo', ['-n', '-k', 'true'], {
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
