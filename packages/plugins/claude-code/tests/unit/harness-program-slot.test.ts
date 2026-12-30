import { describe, expect, test } from 'bun:test';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import type { HarnessProgramSource } from '@ferretry/plugin-logins/contract';
import daemon from '../../daemon/index.ts';
import { CLAUDE_MEMBER, CLAUDE_VERSION } from '../../daemon/lib/release.ts';
import manifest from '../../manifest.ts';

const PINNED = `/fy/downloads/claude-code/${CLAUDE_VERSION}/${CLAUDE_MEMBER}`;

/** The daemon half on a machine whose `PATH` holds no claude; `installed` says whether Ferretry's own copy is on disk. */
function slot(installed: () => boolean): HarnessProgramSource {
  const done = (exitCode: number, stdout = '') => ({ exitCode, signal: null, stdout, stderr: '' });
  const file = { kind: 'file' as const, mode: 0o700 };
  const downloads = {
    resolve: (relative: string) => ({ ok: true as const, value: `/fy/downloads/${relative}` }),
    stat: async (path: string) => (installed() && path === PINNED ? file : undefined),
    lstat: async (path: string) => (installed() && path === PINNED ? file : undefined),
    list: async () => [],
  };
  const built = daemon.build?.({
    manifest,
    needs: {},
    uses: {
      runtimes: { current: () => undefined },
      projects: { current: () => undefined },
      logins: { current: () => undefined },
    },
    hooks: {},
    kernel: {
      roots: { root: () => downloads },
      config: { file: () => undefined, collection: () => new Map() },
      spawn: {
        run: async (program: string, args: readonly string[]) => {
          if (program === PINNED) return done(0, `${CLAUDE_VERSION} (Claude Code)\n`);
          if (program === 'printenv' && args[0] === 'HOME') return done(0, '/home/you\n');
          if (program === 'uname') return done(0, args[0] === '-m' ? 'x86_64\n' : 'Linux\n');
          return done(1);
        },
      },
      clock: { now: () => '2026-12-22T18:00:00.000Z', nowMs: () => 0, sleep: async () => {} },
      log: { debug() {}, info() {}, warn() {}, error() {} },
    },
  } as unknown as DaemonContext<typeof manifest>);
  const hooks = built?.hooks as Record<string, unknown> | undefined;
  return hooks?.['logins.harness-programs:claude-code'] as HarnessProgramSource;
}

describe('Logins asks Claude Code where its program is', () => {
  test('the copy Ferretry installed, which is on no PATH, is found the moment it is there', async () => {
    let installed = false;
    const source = slot(() => installed);
    expect(await source.locate()).toEqual({ found: false });
    installed = true;
    expect(await source.locate()).toEqual({ found: true, path: PINNED });
  });
});
