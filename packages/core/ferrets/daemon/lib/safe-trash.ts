/** Local rules for `fy rm`. Unknown facts refuse; all surviving bytes stay in the work folder's trash for seven days. */
export const TRASH_ENTRY_LIMIT = 2_000;
export const TRASH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
export const TRASH_FOLDER = '.fy-trash';

export function trashRelative(folder: string, given: string): string | undefined {
  const root = folder.replace(/\/+$/u, '');
  if (root === '' || !root.startsWith('/') || given === '' || given.includes('\0')) return undefined;
  const relative = given.startsWith('/') ? (given.startsWith(`${root}/`) ? given.slice(root.length + 1) : '') : given;
  const parts = relative.split('/').filter(part => part !== '' && part !== '.');
  if (parts.length === 0 || parts.some(part => ['..', '.git', TRASH_FOLDER].includes(part.toLowerCase())))
    return undefined;
  return parts.join('/');
}

export function expiredTrash(name: string, now: number): boolean {
  const match = /^(\d{13})-[a-f0-9]{32}$/u.exec(name);
  return match !== null && Number.isFinite(now) && now - Number(match[1]) > TRASH_MAX_AGE_MS;
}

export const selectedPath = (selected: string, path: string): boolean =>
  path === selected || path.startsWith(`${selected}/`);

/** Parsed completely, never a partial clean verdict from a capped or malformed Git reply. */
export interface TrashGit {
  readonly dirty: readonly string[];
  readonly hidden: readonly string[];
  readonly submodules: readonly string[];
}

export function trashGit(status: string, flags: string, stages: string, prefix: string): TrashGit | undefined {
  const terminated = (raw: string) => raw === '' || raw.endsWith('\0');
  if (![status, flags, stages].every(terminated)) return undefined;
  const dirty: string[] = [];
  const records = status.split('\0');
  for (let index = 0; index < records.length - 1; index++) {
    const record = records[index] ?? '';
    if (/^[?!] /u.test(record)) continue;
    const type = record[0];
    const count = type === '1' ? 8 : type === '2' ? 9 : type === 'u' ? 10 : 0;
    const fields = record.split(' ');
    if (count === 0 || fields.length <= count) return undefined;
    const path = fields.slice(count).join(' ');
    if (path.startsWith(prefix)) dirty.push(path.slice(prefix.length));
    if (type === '2') {
      const original = records[++index];
      if (original === undefined || original === '') return undefined;
      if (original.startsWith(prefix)) dirty.push(original.slice(prefix.length));
    }
  }
  const hidden: string[] = [];
  for (const record of flags.split('\0').slice(0, -1)) {
    if (!/^[A-Za-z?] .+/u.test(record)) return undefined;
    if (record[0] !== 'H') hidden.push(record.slice(2));
  }
  const submodules: string[] = [];
  for (const record of stages.split('\0').slice(0, -1)) {
    const match = /^(\d{6}) [a-f0-9]{40,64} [0-3]\t(.+)$/u.exec(record);
    if (match === null) return undefined;
    if (match[1] === '160000') submodules.push(match[2] ?? '');
  }
  return { dirty, hidden, submodules };
}

export function trashGitRefusal(git: TrashGit, selected: string): string | undefined {
  if (git.submodules.some(path => selectedPath(selected, path) || selectedPath(path, selected)))
    return 'another repository or submodule';
  if (git.hidden.some(path => selectedPath(selected, path)))
    return 'tracked path has assume-unchanged or skip-worktree set';
  if (git.dirty.some(path => selectedPath(selected, path)))
    return 'tracked changes are not committed; commit or stash them first';
  return undefined;
}
