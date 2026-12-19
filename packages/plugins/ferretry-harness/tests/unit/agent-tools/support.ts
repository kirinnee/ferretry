import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strictTools } from '../../../agent/tools/index.ts';
import type { StrictToolContext, ToolHost } from '../../../agent/tools/types.ts';

export interface Rig {
  readonly root: string;
  readonly cwd: string;
  readonly home: string;
  readonly outside: string;
  readonly host: ToolHost;
  call(name: string, input: unknown): Promise<{ ok: boolean; text: string }>;
  cleanup(): void;
}

const live: Rig[] = [];

export function makeRig(extra: Partial<StrictToolContext> = {}): Rig {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fyh-tools-')));
  const cwd = join(root, 'work');
  const home = join(root, 'home');
  const outside = join(root, 'outside');
  for (const dir of [cwd, home, outside]) mkdirSync(dir, { recursive: true });
  const host = strictTools({
    cwd,
    home,
    readableRoots: [],
    signal: new AbortController().signal,
    note: () => undefined,
    ...extra,
  });
  const rig: Rig = {
    root,
    cwd,
    home,
    outside,
    host,
    call: (name, input) => host.call(name, input, new AbortController().signal),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
  live.push(rig);
  return rig;
}

export function cleanupRigs(): void {
  for (const rig of live.splice(0)) rig.cleanup();
}
