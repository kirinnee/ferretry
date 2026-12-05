/**
 * What must be true before anything is written: the source is a stopped v4 home, the target is new.
 * Every check reads metadata or the plain-text layout marker only — never a state file's content.
 */
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fenceReport } from './v4/fence.ts';
import { V4_LAYOUT_VERSION, v4Paths } from './v4/layout.ts';
import { LinkOnWritePathError, refuseLinkOnPath } from './v5/no-link.ts';
import { type ResolvedPlace, resolvePlace } from './v5/resolved-place.ts';

export type Preflight =
  | {
      readonly ok: true;
      readonly notes: readonly string[];
      /** Where the new home really is (its parent resolved once) and the folder the write-time link checks start at. */
      readonly to: ResolvedPlace;
    }
  | { readonly ok: false; readonly problems: readonly string[] };

/** Who holds a path open, without reading it. Injected so tests do not depend on the host's process table. */
export interface LockProbe {
  /** `true` held, `false` not held, `undefined` cannot tell on this host. */
  held(path: string): Promise<boolean | undefined>;
  /** Only the cutover's already locked, otherwise empty target may contain daemon.lock before conversion. */
  reservedTarget?(path: string): Promise<boolean>;
}

export async function preflight(from: string, to: string, lock: LockProbe): Promise<Preflight> {
  const problems: string[] = [];
  const v4 = v4Paths(from);

  // The v4 home's own entry is looked at FIRST and never followed: a link there refuses before anything else touches it
  // (no stat, read or realpath), and the message never names what it points to. A link ABOVE it (macOS /var, /tmp) is fine.
  if ((await lstat(from).catch(() => undefined))?.isSymbolicLink() === true) {
    return {
      ok: false,
      problems: [`${from} is a link: replace it with the real folder, then run again`],
    };
  }
  const source = await stat(from).catch(() => undefined);
  if (!source?.isDirectory()) return { ok: false, problems: [`${from} is not a folder`] };

  // First, before anything else in the home is read: a link or non-folder among the folders the steps descend into, or
  // among the entries read below, refuses the whole conversion. Nothing resolves through one.
  const fence = await fenceReport(from);
  if (fence.problems.length > 0) return { ok: false, problems: [...fence.problems] };
  const notes = fence.leftAlone.map(
    path => `${path} is a link: left alone, not carried (5.0 rebuilds the account and shared-history links)`,
  );

  if (await exists(join(from, 'home.json'))) {
    problems.push(`${from} has a home.json: it is already a v5 home, not a v4 one`);
  }
  const marker = await readFile(v4.layoutVersion, 'utf8').catch(() => undefined);
  if (marker === undefined) {
    problems.push(`${from} has no layout-version file, so it is not a v4 home`);
  } else if (marker !== `${V4_LAYOUT_VERSION}\n`) {
    problems.push(
      `${from}/layout-version says ${JSON.stringify(marker.trim())}; this tool converts layout ${V4_LAYOUT_VERSION} (4.291.x and 4.296.x) only. Update v4 to 4.296.x first.`,
    );
  }
  if (await exists(v4.daemonLock)) {
    const held = await lock.held(v4.daemonLock);
    if (held === true) problems.push(`the v4 daemon is still running (it holds ${v4.daemonLock}); stop it first`);
    if (held === undefined) problems.push(`cannot tell whether a v4 daemon holds ${v4.daemonLock} on this host`);
  }

  // The new home is only ever written below a real folder: its own entry is looked at, never followed.
  if ((await lstat(to).catch(() => undefined))?.isSymbolicLink() === true) {
    return {
      ok: false,
      problems: [
        `${to} is a link, so the conversion did not start: replace it with a real folder (or name a new one), then run again`,
      ],
    };
  }
  const resolvedFrom = await realpath(from);
  // The new home's parent is resolved ONCE; every write goes to the resolved place and is lstat-checked from its anchor.
  let place: ResolvedPlace;
  try {
    place = await resolvePlace(to);
    refuseLinkOnPath(place.anchor, place.path, place.pins);
  } catch (error) {
    if (error instanceof LinkOnWritePathError) {
      return {
        ok: false,
        problems: [
          error.reason === 'link'
            ? `${error.link} is a link, so the conversion did not start: replace it with a real folder, then run again`
            : `${error.link} changed while the conversion was starting: put the real folder back, then run again`,
        ],
      };
    }
    throw error;
  }
  const target = await stat(place.path).catch(() => undefined);
  if (target !== undefined) {
    if (!target.isDirectory()) problems.push(`${to} exists and is not a folder`);
    else {
      const contents = await readdir(place.path);
      const reserved =
        contents.length === 1 &&
        contents[0] === 'daemon.lock' &&
        (await lock.reservedTarget?.(join(place.path, 'daemon.lock'))) === true;
      if (contents.length > 0 && !reserved) problems.push(`${to} is not empty; the converter only writes a NEW home`);
    }
  }
  if (inside(resolvedFrom, place.path) || inside(place.path, resolvedFrom)) {
    problems.push(`${to} and ${from} overlap; the new home must be a separate folder`);
  }
  return problems.length === 0 ? { ok: true, notes, to: place } : { ok: false, problems };
}

function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && rel !== child);
}

async function exists(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined)) !== undefined;
}

/**
 * The host's lock probe: on Linux, whether any process has the file open (`/proc/<pid>/fd` links); elsewhere
 * `undefined` unless `lsof` answers. Reads link targets only, never a file.
 */
export function hostLockProbe(procRoot = '/proc'): LockProbe {
  return {
    async held(path) {
      const target = await stat(path);
      if (process.platform === 'linux') {
        let unknown = false;
        const pids = (
          await readdir(procRoot).catch(() => {
            unknown = true;
            return [] as string[];
          })
        ).filter(name => /^\d+$/.test(name));
        for (const pid of pids) {
          const fds = await readdir(`${procRoot}/${pid}/fd`).catch(error => {
            // A process exiting during the scan is absent. Permission/IO errors prove nothing about its open files.
            if (error.code !== 'ENOENT' && error.code !== 'ESRCH') unknown = true;
            return [] as string[];
          });
          for (const fd of fds) {
            const info = await stat(`${procRoot}/${pid}/fd/${fd}`).catch(error => {
              if (error.code !== 'ENOENT' && error.code !== 'ESRCH') unknown = true;
              return undefined;
            });
            if (info?.dev === target.dev && info.ino === target.ino) return true;
          }
        }
        return unknown ? undefined : false;
      }
      try {
        const lsof = Bun.spawnSync(['lsof', '-t', '--', path], { stdout: 'pipe', stderr: 'pipe' });
        if (lsof.stderr.toString().trim() !== '') return undefined;
        if (lsof.exitCode === 0) return lsof.stdout.toString().trim().length > 0;
        if (lsof.exitCode === 1) return false;
        return undefined;
      } catch {
        return undefined;
      }
    },
  };
}
