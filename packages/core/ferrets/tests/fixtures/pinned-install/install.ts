/**
 * One pinned install in a process of its own, over the production spawn adapter and the production `downloads` root: what the
 * memory test measures and what the kill test kills. `bun install.ts <home> <archive> <member> [version] [kill-at]`; the last line it prints is
 * JSON: the outcome and how far the process's own peak memory (`VmHWM`, MB) rose while it installed.
 * `kill-at` ends it with SIGKILL, as the kernel's out-of-memory killer does: `tar` (the program is unpacked), `check` (the version
 * check has said yes) or `move` (the program is at its place, nothing is cleaned up yet).
 */
import { readFileSync } from 'node:fs';
import type { FencedPath, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { nodeFs } from '../../../../kernel/host/index.ts';
import { bunSpawn } from '../../../../kernel/host/adapters/process.ts';
import { rootsPortFor } from '../../../../kernel/host/roots.ts';
import { installPinnedArchive } from '../../../contract/index.ts';

const [home = '', archive = '', member = '', version = '1.0', killAt = ''] = process.argv.slice(2);
const die = (step: string): void => {
  if (killAt === step) process.kill(process.pid, 'SIGKILL');
};
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
const spawn = bunSpawn(env, () => undefined, {}, env);
const roots = rootsPortFor(
  nodeFs(() => crypto.randomUUID()),
  { home, plugin: 'tool', worktrees: `${home}-w` },
  ['downloads'],
  () => undefined,
);
const root = roots.root('downloads');
const place = (relative: string): FencedPath => {
  const at = root.resolve(relative);
  if (!at.ok) throw new Error(at.error);
  return at.value;
};
const destination = place(`tool/${version}/bin/tool`);
const watched: RootHandle = {
  ...root,
  publishFile: async (held, to, options) => {
    await root.publishFile?.(held, to, options);
    if (to === destination) die('move');
  },
};
const kernel = {
  fetch: { request: async () => new Response(Bun.file(archive)) },
  roots: { root: () => watched },
  spawn: {
    ...spawn,
    runBytes: async (program: string, args: readonly string[], options?: Parameters<typeof spawn.runBytes>[2]) => {
      const done = await spawn.runBytes(program, args, options);
      if (args[0] === '-xzf') die('tar');
      return done;
    },
  },
} as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
const bytes = new Uint8Array(await Bun.file(archive).arrayBuffer());
const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
/** The kernel's own high-water mark of this process; `0` where there is no `/proc` (the memory test runs on Linux only). */
const peak = (): number => {
  try {
    return Number(/VmHWM:\s+(\d+)/u.exec(readFileSync('/proc/self/status', 'utf8'))?.[1] ?? 0) / 1024;
  } catch {
    return 0;
  }
};
const before = peak();
const outcome = await installPinnedArchive(kernel, {
  label: 'Tool',
  pin: { url: 'https://releases.example.test/tool.tar.gz', bytes: bytes.byteLength, sha256 },
  member,
  destination,
  candidate: {
    path: place(`tool/${version}/candidate/bin/tool`),
    refusal: 'refused',
    accept: async () => {
      die('check');
      return true;
    },
  },
});
process.stdout.write(`${JSON.stringify({ outcome, grewMb: Math.round(peak() - before) })}\n`);
