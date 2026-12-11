/**
 * The check a fake agy cannot make: after a REAL sign-in from the app (Onboarding › Sign in › Antigravity), which file did agy
 * write its sign-in into, and does a refresh write through the same name?
 *
 *     bun scripts/local/agy-sign-in-files.ts <FY_HOME>            # list, once after the sign-in
 *     bun scripts/local/agy-sign-in-files.ts <FY_HOME> --again    # list again later (a refresh), and say what changed
 *
 * It reads the machine sign-in home (`<FY_HOME>/state/antigravity/agent-homes/antigravity-sign-in`) and prints, per file, its
 * path RELATIVE to that home, size, mode, link count and modified time, and whether the name looks like a sign-in. It NEVER
 * reads a file's contents and never prints one. The first run saves what it saw to `<home>/.agy-files.json` next to nothing
 * secret (names and sizes only); `--again` compares against it, which shows whether the sign-in file was REPLACED (new inode:
 * a rename-over, which a file link cannot follow) or WRITTEN IN PLACE (same inode, new mtime: a link can follow).
 */
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const fyHome = process.argv[2];
if (fyHome === undefined) {
  console.error('usage: bun scripts/local/agy-sign-in-files.ts <FY_HOME> [--again]');
  process.exit(2);
}
const home = join(fyHome, 'state', 'antigravity', 'agent-homes', 'antigravity-sign-in');
const SAVED = join(home, '.agy-files.json');
const LOOKS_LIKE_SIGN_IN = /token|secret|cred|auth|oauth|account/iu;

interface Seen {
  readonly size: number;
  readonly mode: string;
  readonly links: number;
  readonly inode: number;
  readonly mtime: string;
}

function walk(directory: string, out: Map<string, Seen>): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (path === SAVED) continue;
    if (entry.isDirectory()) walk(path, out);
    else {
      const info = lstatSync(path);
      out.set(relative(home, path), {
        size: info.size,
        mode: (info.mode & 0o777).toString(8),
        links: info.nlink,
        inode: info.ino,
        mtime: info.mtime.toISOString(),
      });
    }
  }
}

const now = new Map<string, Seen>();
try {
  walk(home, now);
} catch {
  console.error(`No sign-in home at ${home}. Sign in from the app first (and check FY_HOME).`);
  process.exit(1);
}
let before: Record<string, Seen> | undefined;
if (process.argv.includes('--again')) {
  try {
    before = JSON.parse(readFileSync(SAVED, 'utf8')) as Record<string, Seen>;
  } catch {
    console.error('Nothing saved yet: run it once without --again right after the sign-in.');
    process.exit(1);
  }
}
for (const [name, seen] of [...now].sort(([a], [b]) => a.localeCompare(b))) {
  const flag = LOOKS_LIKE_SIGN_IN.test(name) ? '  <- looks like a sign-in' : '';
  const was = before?.[name];
  const change =
    before === undefined
      ? ''
      : was === undefined
        ? '  [NEW]'
        : was.inode !== seen.inode
          ? '  [REPLACED: new inode, a file link would not follow]'
          : was.mtime !== seen.mtime
            ? '  [WRITTEN IN PLACE: same inode]'
            : '  [unchanged]';
  console.log(`${name}\t${seen.size}B\tmode ${seen.mode}\tlinks ${seen.links}${flag}${change}`);
}
if (before === undefined) writeFileSync(SAVED, JSON.stringify(Object.fromEntries(now)), { mode: 0o600 });
