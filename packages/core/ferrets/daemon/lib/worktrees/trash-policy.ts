/** Only ignored directories with these whole path components are known to be reproducible. Their bytes still move. */
const REBUILDABLE = new Set(['node_modules', '.direnv', 'coverage', 'dist']);
export const WORKTREE_TRASH_KEEP_MS = 7 * 24 * 60 * 60_000;

/** Name only, never contents. An incomplete, malformed or unknown listing fails closed. */
export function valuableIgnoredName(status: string): string | undefined {
  const rows = status.split('\0');
  if (rows.pop() !== '') throw new Error('incomplete ignored-file listing');
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.startsWith('2 ')) {
      i++;
      continue;
    }
    if (!row.startsWith('! ')) continue;
    const name = row.slice(2);
    if (name === '.fy-trash/' || name.startsWith('.fy-trash/')) continue;
    const parts = name.replace(/\/$/u, '').split('/');
    if (
      parts.some(part => part === '' || part === '.' || part === '..') ||
      !parts.some((part, index) => REBUILDABLE.has(part) && (index < parts.length - 1 || name.endsWith('/')))
    )
      return name;
  }
  return undefined;
}
