/**
 * Launches at the same moment (heavenly saw 7 of 10 starts refused): the folder adapters empty ONE folder in several steps, and
 * two launches that interleave them removed it under each other's mode change. These rows run the REAL adapters over a real
 * disk, and every step yields first, so a run that is not given its own turn is overlapped for sure (a fake folder that can
 * never clash would prove nothing).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import type { RootsPort } from '@ferretry/kernel/contract';
import { nodeFs } from '@ferretry/kernel/host';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { rootGhShimFolder, rootRunFolder } from '../../daemon/adapters/run-folder.ts';
import { closeGhConfig, installGhShim } from '../../daemon/features/gh-shim/shim.ts';
import { testClient } from './run-folder.ts';

const clean: (() => void)[] = [];
afterEach(() => {
  for (const undo of clean.splice(0).reverse()) undo();
});

type Step = 'makeDirectory' | 'setMode' | 'remove' | 'list';
const STEPS: readonly Step[] = ['makeDirectory', 'setMode', 'remove', 'list'];
const yieldOnce = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/** What a test does to the roots: see every step on one folder, fail one, or hold one. */
interface Watch {
  readonly trace: Step[];
  failNext?: Step;
  hold?: { readonly step: Step; readonly folder: string; readonly until: Promise<void> };
}

function world(only: string, watch: Watch) {
  const home = mkdtempSync(join(tmpdir(), 'turns-'));
  clean.push(() => {
    const narrowed = [
      join(home, 'state/git-accounts/agent-homes/gh/pane-gh-config'),
      join(home, 'state/git-accounts/downloads/a.gpg-public'),
    ];
    for (const path of narrowed) if (existsSync(path)) chmodSync(path, 0o700);
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(home, 'state/git-accounts/downloads'), { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'state/git-accounts/agent-homes'), { mode: 0o700 });
  const real = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'git-accounts', worktrees: `${home}-worktrees` },
    ['downloads', 'agent-homes'],
    () => undefined,
    { setMode: true },
  );
  const watched: Pick<RootsPort, 'root'> = {
    root: ((...asked: Parameters<RootsPort['root']>) => {
      const handle = real.root(...asked) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      const wrapped: Record<string, unknown> = { ...handle };
      for (const step of STEPS) {
        const inner = handle[step];
        if (inner === undefined) continue;
        wrapped[step] = async (path: string, ...rest: unknown[]) => {
          if (typeof path === 'string' && path.includes(only)) {
            watch.trace.push(step);
            await yieldOnce();
            if (watch.hold?.step === step && path.includes(watch.hold.folder)) {
              // One folder is held, once: the folder beside it must run on.
              const held = watch.hold;
              watch.hold = undefined;
              await held.until;
            }
            if (watch.failNext === step) {
              watch.failNext = undefined;
              throw new Error('synthetic step failure');
            }
          }
          return await inner.call(handle, path, ...rest);
        };
      }
      return wrapped;
    }) as unknown as RootsPort['root'],
  };
  return { home, roots: watched };
}

const GH_RUN: readonly Step[] = ['makeDirectory', 'setMode', 'remove', 'makeDirectory', 'setMode'];
const repeated = (run: readonly Step[], times: number): Step[] => Array.from({ length: times }, () => [...run]).flat();
const modeOf = (path: string): number => statSync(path).mode & 0o777;

describe('the pane gh config under launches at the same moment', () => {
  test('ten closes at once all get their part, one run after another, and leave it empty and 0500', async () => {
    const watch: Watch = { trace: [] };
    const { roots } = world('pane-gh-config', watch);
    const folder = rootGhShimFolder(roots);
    const answers = await Promise.all(Array.from({ length: 10 }, () => closeGhConfig(folder)));
    expect(new Set(answers)).toEqual(new Set([`${folder.path}/pane-gh-config`]));
    expect(watch.trace).toEqual(repeated(GH_RUN, 10));
    expect(readdirSync(`${folder.path}/pane-gh-config`)).toEqual([]);
    expect(modeOf(`${folder.path}/pane-gh-config`)).toBe(0o500);
  });

  test('a mix of installs and closes at once share the one queue: all answer, the shims are written, nothing overlaps', async () => {
    const watch: Watch = { trace: [] };
    const { roots } = world('pane-gh-config', watch);
    const folder = rootGhShimFolder(roots);
    const client = testClient('/synthetic-installed/fy');
    const answers = await Promise.all(
      Array.from({ length: 10 }, (_, at) =>
        at % 2 === 0 ? installGhShim(folder, client).then(found => found?.paneConfig) : closeGhConfig(folder),
      ),
    );
    expect(new Set(answers)).toEqual(new Set([`${folder.path}/pane-gh-config`]));
    expect(watch.trace).toEqual(repeated(GH_RUN, 10));
    expect(readFileSync(`${folder.path}/shims/gh`, 'utf8')).toContain('exec /synthetic-installed/fy gh -- "$@"');
    expect(readFileSync(`${folder.path}/shims/git-ssh`, 'utf8')).toContain('git-ssh');
    expect(readdirSync(`${folder.path}/pane-gh-config`)).toEqual([]);
    expect(modeOf(`${folder.path}/pane-gh-config`)).toBe(0o500);
  });

  test('a run that fails is not kept: it fails for its own caller only, and the one in line behind it runs anew', async () => {
    const watch: Watch = { trace: [], failNext: 'remove' };
    const { roots } = world('pane-gh-config', watch);
    const folder = rootGhShimFolder(roots);
    const settled = await Promise.allSettled([closeGhConfig(folder), closeGhConfig(folder), closeGhConfig(folder)]);
    // Which call meets the failure first is not fixed (each asks first whether the folder is private): exactly one does.
    expect(settled.map(each => each.status).toSorted()).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    expect(await closeGhConfig(folder)).toBe(`${folder.path}/pane-gh-config`);
    expect(readdirSync(`${folder.path}/pane-gh-config`)).toEqual([]);
    expect(modeOf(`${folder.path}/pane-gh-config`)).toBe(0o500);
  });

  test('what a ferret left in the folder (a file, a folder with a file) is gone after ten launches at once', async () => {
    const watch: Watch = { trace: [] };
    const { roots } = world('pane-gh-config', watch);
    const folder = rootGhShimFolder(roots);
    await closeGhConfig(folder);
    const config = `${folder.path}/pane-gh-config`;
    chmodSync(config, 0o700);
    writeFileSync(`${config}/hosts.yml`, 'oauth_token: left-behind');
    mkdirSync(`${config}/extensions`);
    writeFileSync(`${config}/extensions/README`, 'left-behind');
    await Promise.all(Array.from({ length: 10 }, () => closeGhConfig(folder)));
    expect(readdirSync(config)).toEqual([]);
    expect(modeOf(config)).toBe(0o500);
  });

  test('a folder that is not private is refused by every one of ten launches at once, and nothing is emptied', async () => {
    const watch: Watch = { trace: [] };
    const { roots } = world('pane-gh-config', watch);
    const folder = rootGhShimFolder(roots);
    expect(await folder.isPrivate()).toBe(true);
    chmodSync(folder.path, 0o777);
    clean.push(() => chmodSync(folder.path, 0o700));
    const settled = await Promise.allSettled(Array.from({ length: 10 }, () => closeGhConfig(folder)));
    expect(settled.every(each => each.status === 'rejected' && each.reason instanceof LaunchRefusal)).toBe(true);
    expect(await installGhShim(folder, testClient('fy'))).toBeUndefined();
    expect(watch.trace).toEqual([]);
  });
});

describe('a GPG public home under two kits at the same moment', () => {
  const GPG_RUN: readonly Step[] = ['setMode', 'list', 'setMode'];

  test('the same home is emptied one run at a time: no run opens the folder under another’s clearing', async () => {
    const watch: Watch = { trace: [] };
    const { roots } = world('a.gpg-public', watch);
    const folder = rootRunFolder(roots.root('downloads'));
    await folder.emptyDirectory('a.gpg-public', 0o700);
    watch.trace.length = 0;
    await Promise.all(Array.from({ length: 10 }, () => folder.emptyDirectory('a.gpg-public', 0o700)));
    expect(watch.trace).toEqual(repeated(GPG_RUN, 10));
    expect(readdirSync(`${folder.path}/a.gpg-public`)).toEqual([]);
    expect(modeOf(`${folder.path}/a.gpg-public`)).toBe(0o700);
  });

  test('another folder never waits for it', async () => {
    let release: () => void = () => undefined;
    const until = new Promise<void>(resolve => {
      release = resolve;
    });
    const watch: Watch = { trace: [], hold: { step: 'list', folder: 'a.gpg-public', until } };
    const { roots } = world('.gpg-public', watch);
    const folder = rootRunFolder(roots.root('downloads'));
    const first = folder.emptyDirectory('a.gpg-public', 0o700);
    await folder.emptyDirectory('b.gpg-public', 0o700);
    expect(existsSync(`${folder.path}/b.gpg-public`)).toBe(true);
    release();
    await first;
    expect(modeOf(`${folder.path}/a.gpg-public`)).toBe(0o700);
  });
});
