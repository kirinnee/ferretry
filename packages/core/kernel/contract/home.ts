import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import type { RootName } from './ports.ts';

/** The whole-home format. A reader accepts exactly this one (§9.3). */
export const HOME_FORMAT = 1 as const;

export const HomeJsonSchema = z.strictObject({
  format: z.literal(HOME_FORMAT),
  createdBy: z.string().min(1),
  createdAt: InstantSchema,
});
export type HomeJson = z.infer<typeof HomeJsonSchema>;

/**
 * The folders a first boot makes inside the home BEFORE `home.json`, in the order it makes them: the one list `openHome`
 * creates from and `decideHome` recognises, so a boot killed in that few-ms window leaves what the next boot knows as its own.
 */
export const HOME_SCAFFOLDING_FOLDERS = ['config', 'state', 'state/kernel', 'run', 'logs'] as const;

/** The one file inside that scaffolding: the home lock (`run/daemon.lock`, §9.2), taken before `openHome` and carrying no state. */
export const HOME_SCAFFOLDING_FILES = ['run/daemon.lock'] as const;

/**
 * The one file a NEW home is given, and what it says: Board, Agenda and Topics on (the `work` switch, docs/board.md), Loops left
 * off. Written by `openHome` as the very next write AFTER `home.json`, and only when no such file is there: a home that EXISTS is
 * never given it (the default in the code stays "off"), and no reader of a half-made home has to know this file.
 */
export const HOME_PLUGINS_FILE = 'config/plugins.yaml';
export const HOME_PLUGINS_TEXT =
  '# work: on runs Agenda, Board and Topics; work: off turns all three off. Also in Settings, General, Plugins.\nwork: on\n';

/** The largest the lock file may be and still be ours: it holds no state, so a bigger one is somebody's file. */
export const HOME_LOCK_MAX_BYTES = 65_536;

/**
 * The temp file `writeAtomic` leaves at the top of the home when a boot is killed between writing it and renaming it
 * over `home.json` (`home.json.<random>.tmp`): a few hundred bytes of ours, never anybody's file.
 */
export const HOME_JSON_TEMP = /^home\.json\.[A-Za-z0-9_-]+\.tmp$/;
export const HOME_JSON_TEMP_MAX_BYTES = 4096;

/** The most entries a probe looks at inside a home with no `home.json`; more than this is not scaffolding. */
export const HOME_SCAN_LIMIT = 200;

/** One thing found inside a home (looked at without following a link); `path` is relative to the home, with `/`. */
export interface HomeEntry {
  readonly path: string;
  readonly kind: 'directory' | 'file' | 'link' | 'other';
  /** Bytes, for a file; absent for anything else. */
  readonly size?: number;
}

/**
 * What the kernel (or `fy`) found at `FY_HOME`, read by the adapter; `decideHome` itself touches nothing.
 * `no-home-json`: `entries` is everything inside (at most {@link HOME_SCAN_LIMIT}), `'too-many'` when there was more,
 * and absent when the reader did not look.
 */
export type HomeProbe =
  | { readonly kind: 'missing' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'io-error'; readonly message: string }
  | { readonly kind: 'no-home-json'; readonly entries?: readonly HomeEntry[] | 'too-many' }
  | { readonly kind: 'home-json'; readonly text: string };

export type HomeDecision =
  | { readonly kind: 'create' }
  | { readonly kind: 'start'; readonly home: HomeJson }
  | {
      readonly kind: 'refuse';
      readonly found: 'not-empty-no-home-json' | 'unreadable' | 'lower-format' | 'higher-format' | 'io-error';
      readonly sentence: string;
    };

/** What a refused home from an older Ferretry is told: 5.0 reads no older home and converts nothing (owner rule, 2026-12-20). */
export const OLDER_HOME_REMEDY =
  "Ferretry 5 does not read an older Ferretry's home. If it is Ferretry 4's, do this in this order: first `fy daemon uninstall` (a stop alone lets its service come back at the next login), " +
  'then restart the computer (that ends its ferrets), then move this folder aside or delete it, then `fy daemon install`, and Ferretry starts empty. ' +
  'Or point FY_HOME at another folder.';

/**
 * The same sentence, said by something that is NOT Ferretry 5 yet: the install line and Homebrew refuse BEFORE they put 5 in place, so `fy`
 * is still version 4 and "then `fy daemon install`" would start an empty version 4. Only the last step differs from
 * {@link OLDER_HOME_REMEDY}, and Homebrew's names the way back: its two casks conflict, so a person removes 4 first and then has no `fy`; scripts/release/install.sh and the cask's block in .goreleaser.yaml carry these words, and tests keep each equal.
 */
export const OLDER_HOME_REMEDY_BY_INSTALLER = {
  installLine:
    "Ferretry 5 does not read an older Ferretry's home. If it is Ferretry 4's, do this in this order: first `fy daemon uninstall` (a stop alone lets its service come back at the next login), " +
    'then restart the computer (that ends its ferrets), then move this folder aside or delete it, then run this install line again, and Ferretry starts empty. ' +
    'Or point FY_HOME at another folder.',
  homebrew:
    "Ferretry 5 does not read an older Ferretry's home. If it is Ferretry 4's, do this in this order: first `fy daemon uninstall` (a stop alone lets its service come back at the next login), " +
    'then restart the computer (that ends its ferrets), then move this folder aside or delete it, then run this Homebrew command again, then `fy daemon install`, and Ferretry starts empty.' +
    ' Is `fy` gone, because Ferretry 4 was already uninstalled? `brew install --cask kirinnee/ferretry/ferretry@4` brings it back, with everything in this folder.',
} as const;

const NOT_A_HOME_SENTENCE = (home: string): string =>
  `${home} is not empty and has no home.json, so Ferretry will not use or change it.\n` +
  `${OLDER_HOME_REMEDY}\n` +
  'If it is a Ferretry 5 home whose home.json was lost, restore home.json from a backup.';

/** What a reader of a home must offer the scan: a look at one path without following a link, and a folder's names. */
export interface HomeScanPort {
  lstat(path: string): Promise<{ readonly kind: HomeEntry['kind']; readonly size: number } | undefined>;
  list(path: string): Promise<readonly string[]>;
}

/**
 * Everything inside `home` (`top`: its names, already listed), for `decideHome`: the ONE scan, shared by the daemon's probe
 * and `fy`'s home marker. Bounded: no more than {@link HOME_SCAN_LIMIT} entries, `'too-many'` past that. A path that
 * is gone by the time it is looked at (another daemon setting the home up) is not an entry. Reads only.
 */
export async function scanHomeEntries(
  port: HomeScanPort,
  home: string,
  top: readonly string[],
): Promise<readonly HomeEntry[] | 'too-many'> {
  const found: HomeEntry[] = [];
  const queue = [...top];
  for (let next = 0; next < queue.length; next += 1) {
    if (queue.length > HOME_SCAN_LIMIT) return 'too-many';
    const path = queue[next] as string;
    const info = await port.lstat(`${home}/${path}`);
    if (info === undefined) continue;
    found.push(info.kind === 'file' ? { path, kind: info.kind, size: info.size } : { path, kind: info.kind });
    if (info.kind === 'directory') for (const name of await port.list(`${home}/${path}`)) queue.push(`${path}/${name}`);
  }
  return found;
}

/**
 * Whether everything inside is a folder, the lock file or the `home.json` temp file this daemon makes itself: a first boot killed before it wrote
 * `home.json` left exactly that, and nothing of anybody's. A link, an unknown name or a file anywhere else is not.
 */
function onlyOurScaffolding(entries: readonly HomeEntry[] | 'too-many' | undefined): boolean {
  if (entries === undefined || entries === 'too-many') return false;
  const folders: readonly string[] = HOME_SCAFFOLDING_FOLDERS;
  const files: readonly string[] = HOME_SCAFFOLDING_FILES;
  const smallFile = (entry: HomeEntry, cap: number): boolean =>
    entry.kind === 'file' && (entry.size ?? Number.POSITIVE_INFINITY) <= cap;
  return entries.every(entry =>
    entry.kind === 'directory'
      ? folders.includes(entry.path)
      : files.includes(entry.path)
        ? smallFile(entry, HOME_LOCK_MAX_BYTES)
        : HOME_JSON_TEMP.test(entry.path) && smallFile(entry, HOME_JSON_TEMP_MAX_BYTES),
  );
}

/**
 * The one question the kernel asks on start (§9.3); `fy` calls the same function. The product never decides that a
 * folder is an old home and never moves a whole home: anything but nothing, empty (or only the folders and lock a
 * first boot makes), or a format-1 `home.json` is refused with nothing touched. Pure and total.
 */
export function decideHome(home: string, probe: HomeProbe): HomeDecision {
  switch (probe.kind) {
    case 'missing':
    case 'empty':
      return { kind: 'create' };
    case 'io-error':
      return {
        kind: 'refuse',
        found: 'io-error',
        sentence: `Ferretry could not read ${home} (${probe.message}), so it will not use or change it.`,
      };
    case 'no-home-json':
      // Our own empty scaffolding is a home whose first boot was cut short: it is empty, so the next boot sets it up.
      if (onlyOurScaffolding(probe.entries)) return { kind: 'create' };
      return { kind: 'refuse', found: 'not-empty-no-home-json', sentence: NOT_A_HOME_SENTENCE(home) };
    case 'home-json': {
      let decoded: unknown;
      try {
        decoded = JSON.parse(probe.text);
      } catch {
        return unreadable(home);
      }
      const format =
        typeof decoded === 'object' && decoded !== null ? (decoded as Record<string, unknown>).format : undefined;
      if (typeof format === 'number' && Number.isInteger(format) && format !== HOME_FORMAT) {
        const lower = format < HOME_FORMAT;
        return {
          kind: 'refuse',
          found: lower ? 'lower-format' : 'higher-format',
          sentence: lower
            ? `${home} is a home from an older Ferretry (format ${format}). ${OLDER_HOME_REMEDY}`
            : `${home} was written by a newer Ferretry (format ${format}); update Ferretry to use it.`,
        };
      }
      const parsed = HomeJsonSchema.safeParse(decoded);
      return parsed.success ? { kind: 'start', home: parsed.data } : unreadable(home);
    }
  }
}

function unreadable(home: string): HomeDecision {
  return {
    kind: 'refuse',
    found: 'unreadable',
    sentence: `${home}/home.json cannot be read, so Ferretry will not use or change ${home}. Restore it from a backup.`,
  };
}

/** The moved-aside suffix, defined once (§9.3): `<FY_HOME>-before-<YYYY-MM-DD-HHMM>`, `state/<id>-before-<…>`. */
export const BEFORE_SUFFIX = /-before-\d{4}-\d{2}-\d{2}-\d{4}$/;

/**
 * What stands behind the home's name in the name of ANOTHER whole home beside it, each with the vault, its key and the logins:
 * the one moved aside by hand ({@link BEFORE_SUFFIX}), and what `scripts/release/update.sh` and `nix-update.sh` make: the copy an
 * update takes (`-before-<YYYYMMDD-HHMMSS>`, `.part` while it is written, `.deleting` while the press in Settings deletes it), and on the way back the newer data
 * (`-newer-`) and the copy that is put in its place (`-back-`). A script cannot import this:
 * `scripts/release/tests/home-names.test.ts` turns red when one makes a name that is not fenced.
 */
const OTHER_HOME = /^-(?:before-\d{4}-\d{2}-\d{2}-\d{4}|(?:before|newer|back)-\d{8}-\d{6}(?:\.part|\.deleting)?)$/;
/** The same by the start of the name, for the fence: a name that is only half there, or has more behind it, is refused too. */
const OTHER_HOME_START = /^-(?:before-|(?:newer|back)-\d)/;

/** Whether `entry`, a name beside the home called `homeName`, is exactly the name of another whole home. */
export function isOtherHome(homeName: string, entry: string): boolean {
  return entry.startsWith(homeName) && OTHER_HOME.test(entry.slice(homeName.length));
}

/**
 * Whether an absolute, symlink-resolved path is inside the fence (§7.7, §9.3): the live home, every other home
 * beside it (`<home>-before-*`, `<home>-newer-<date>`, `<home>-back-<date>`), and every `state/<id>-before-*` folder. Every root handle, file tool, import, catalog
 * install, attachment and upload staging asks this after resolving symlinks. Pure; paths use `/`.
 */
export function insideFence(home: string, resolvedPath: string): boolean {
  const homePath = stripTrailingSlash(home);
  const path = stripTrailingSlash(resolvedPath);
  if (path === homePath || path.startsWith(`${homePath}/`)) return true;
  const parent = homePath.slice(0, homePath.lastIndexOf('/') + 1);
  const homeName = homePath.slice(parent.length);
  if (!path.startsWith(parent)) return false;
  const first = path.slice(parent.length).split('/')[0] ?? '';
  return first.startsWith(homeName) && OTHER_HOME_START.test(first.slice(homeName.length));
}

/**
 * The folder, relative to the home, of one plugin's internal root: `state/<plugin>/<root>` (the roots the kernel makes:
 * `agent-homes`, `downloads`, `credentials`, `sessions`). ONE fact with three readers: the base the kernel makes
 * and serves (`host/roots.ts`), the home fence that pins each such folder by identity (`host/fence-guard.ts`), and a
 * plugin that must name its own folder to a program outside it (Ferrets' `FERRET_SESSIONS_FOLDER`). Pure.
 */
export function internalRootFolder(plugin: string, root: RootName): string {
  return `state/${plugin}/${root}`;
}

function stripTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}
