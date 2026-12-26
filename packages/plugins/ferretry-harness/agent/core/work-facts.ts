/**
 * What the system prompt says about a work folder: its git branch, its skills and the instruction files a person left there.
 * Everything is read defensively: a missing or unreadable file is "nothing", never a failure of the session.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { InstructionFile, SessionEnv } from '../../contract/index.ts';
import type { WorkFacts } from './agent.ts';

/** Instruction files are cut here (characters), each. */
const MAX_INSTRUCTION_CHARS = 40_000;
const MAX_SKILLS = 100;

/**
 * The enclosing git work tree of `cwd` and its branch, when `cwd` is in one. The walk goes up to the filesystem root, or, when a
 * `ceiling` is given, no further than that folder (it is looked at, nothing above it is): a test says "no repository" about its own folder.
 * The product never passes one.
 */
export function gitFacts(cwd: string, ceiling?: string): SessionEnv['git'] {
  let dir = cwd;
  for (;;) {
    const dotGit = join(dir, '.git');
    if (existsSync(dotGit)) {
      try {
        const head = statSync(dotGit).isDirectory() ? readFileSync(join(dotGit, 'HEAD'), 'utf8') : '';
        const branch = /^ref: refs\/heads\/(.+)$/mu.exec(head)?.[1]?.trim();
        return { root: dir, ...(branch === undefined ? {} : { branch }) };
      } catch {
        return { root: dir };
      }
    }
    const up = dirname(dir);
    if (up === dir || dir === ceiling) return undefined;
    dir = up;
  }
}

function frontmatter(text: string): { name?: string; description?: string } {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)?.[1] ?? '';
  const field = (key: string): string | undefined =>
    new RegExp(`^${key}:\\s*(.+)$`, 'mu')
      .exec(block)?.[1]
      ?.trim()
      .replace(/^["']|["']$/gu, '');
  const name = field('name');
  const description = field('description');
  return { ...(name === undefined ? {} : { name }), ...(description === undefined ? {} : { description }) };
}

/** The skills under `<root>/<name>/SKILL.md`. */
function skillsUnder(root: string): SessionEnv['skills'] {
  let entries: string[];
  try {
    entries = readdirSync(root).sort();
  } catch {
    return [];
  }
  const found: { name: string; description: string; path: string }[] = [];
  for (const entry of entries) {
    const path = join(root, entry, 'SKILL.md');
    try {
      const meta = frontmatter(readFileSync(path, 'utf8'));
      found.push({ name: meta.name ?? entry, description: meta.description ?? '', path });
    } catch {
      // not a skill folder
    }
  }
  return found;
}

/** `handoffs` are the ferret's own hand-off folders (`AgentEnv.readable`): readable even before they exist, never writable. */
export function workFacts(home: string, cwd: string, handoffs: readonly string[] = []): WorkFacts {
  const roots = [join(home, 'skills'), join(cwd, '.claude', 'skills')];
  const git = gitFacts(cwd);
  return {
    ...(git === undefined ? {} : { git }),
    skills: roots.flatMap(skillsUnder).slice(0, MAX_SKILLS),
    readableRoots: [home, ...handoffs, ...roots.filter(root => existsSync(root))],
  };
}

function readBounded(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8').slice(0, MAX_INSTRUCTION_CHARS);
  } catch {
    return undefined;
  }
}

/** The user's (`<home>/AGENTS.md`) and the project's (`AGENTS.md`, else `CLAUDE.md`, in the work folder) instruction files. */
export function readInstructionFiles(home: string, cwd: string): readonly InstructionFile[] {
  const files: InstructionFile[] = [];
  const user = join(home, 'AGENTS.md');
  const userText = readBounded(user);
  if (userText !== undefined) files.push({ path: user, scope: 'user', text: userText });
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const path = join(cwd, name);
    const text = readBounded(path);
    if (text === undefined) continue;
    files.push({ path, scope: 'project', text });
    break;
  }
  return files;
}
