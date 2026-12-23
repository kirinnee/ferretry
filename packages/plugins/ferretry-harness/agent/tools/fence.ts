// The path fence. Ferretry-owned (upstream OpenCode asks the person; this harness refuses instead, because the
// ferret's limits and Warden already own "ask"). Writes land only inside `cwd` plus explicitly writable roots;
// reads inside those plus the readable roots and the harness's own spill/skills folders. Every check is made on the
// REAL path (symlinks resolved), so a link that leads out of the fence is refused whatever it is called.
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { ToolError } from './errors';
import type { StrictToolContext } from './types';

interface Resolved {
  /** The absolute path the model named (or `cwd`-relative resolved) — what output shows. */
  readonly display: string;
  /** The same place with every symlink resolved — what the tool actually touches. */
  readonly real: string;
}

export interface Fence {
  readonly cwd: string;
  resolveRead(input: string): Promise<Resolved>;
  resolveWrite(input: string): Promise<Resolved>;
}

const inside = (real: string, root: string): boolean =>
  real === root || real.startsWith(root.endsWith(sep) ? root : root + sep);

/** realpath of the longest existing prefix, with the missing tail re-appended; a dangling link is refused. */
async function realpathDeep(abs: string): Promise<string> {
  const tail: string[] = [];
  let current = abs;
  for (;;) {
    try {
      return join(await realpath(current), ...tail);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === 'ELOOP') throw new ToolError(`Too many levels of symbolic links: ${abs}`);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw new ToolError(`Cannot resolve path ${abs}: ${(cause as Error).message}`);
      }
      const link = await lstat(current).catch(() => undefined);
      if (link?.isSymbolicLink()) throw new ToolError(`Refusing a dangling symbolic link: ${current}`);
      const parent = dirname(current);
      if (parent === current) return join(current, ...tail);
      tail.unshift(basename(current));
      current = parent;
    }
  }
}

/** A root's real path, also when the folder does not exist yet: it is made later, and its files are then judged by their real path. */
const canonical = async (path: string): Promise<string> => await realpathDeep(resolve(path)).catch(() => resolve(path));

export function createFence(ctx: StrictToolContext): Fence {
  const cwdAbs = resolve(ctx.cwd);
  const roots = (async () => {
    const cwd = await canonical(cwdAbs);
    const writable = [cwd, ...(await Promise.all((ctx.writableRoots ?? []).map(r => canonical(resolve(cwdAbs, r)))))];
    const harness = [join(ctx.home, 'tool-output'), ctx.skillsDir ?? join(ctx.home, 'skills')];
    const readable = [
      ...writable,
      ...(await Promise.all([...(ctx.readableRoots ?? []).map(r => resolve(cwdAbs, r)), ...harness].map(canonical))),
    ];
    return { cwd, writable, readable };
  })();

  async function resolveIn(input: string, mode: 'read' | 'write'): Promise<Resolved> {
    if (!input || input.includes('\0')) throw new ToolError('A file path is required');
    const display = normalize(isAbsolute(input) ? input : resolve(cwdAbs, input));
    const real = await realpathDeep(display);
    const { cwd, writable, readable } = await roots;
    const allowed = mode === 'write' ? writable : readable;
    if (allowed.some(root => inside(real, root))) return { display, real };
    const throughLink = real !== display && [...writable, ...readable].some(root => inside(display, root));
    const where =
      mode === 'write'
        ? `the work folder (${cwd}) and its writable roots`
        : `the work folder (${cwd}) and its readable roots`;
    throw new ToolError(
      throughLink
        ? `Refusing to ${mode} ${display}: it resolves through a symbolic link to ${real}, which is outside ${where}.`
        : `Refusing to ${mode} ${display}: it is outside ${where}.`,
    );
  }

  return {
    cwd: cwdAbs,
    resolveRead: input => resolveIn(input, 'read'),
    resolveWrite: input => resolveIn(input, 'write'),
  };
}
