/**
 * A machine with project shells, for the SITs that start a ferret on one: a real `fyd` (the fresh-machine fixture), a real private
 * tmux, a `fy` on the daemon's own PATH, and a `claude` that says what its pane can see and then signals done. A shell is "built"
 * the way `nix print-dev-env` leaves it: the lock the daemon wrote and the cache entry it reads (a real build needs a network name,
 * and a real `nix` on the machine is found before any stand-in). The shell has a PATH that holds only its own folder, as a real one
 * holds only `/nix/store/…` folders: that is the whole fault. `startRig` brings the machine up and gives back the helpers a SIT needs.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from './fresh-daemon.ts';

const ROOT = path.resolve(import.meta.dir, '../../../../..');
/** The programs the fake `claude` and a pane shell need; a nix shell has them in its coreutils. */
const TOOLS = [
  'sh',
  'setsid',
  'timeout',
  'mv',
  'sed',
  'date',
  'mkdir',
  'cat',
  'awk',
  'sleep',
  'dirname',
  'head',
  'tr',
  'cp',
  'env',
  'sort',
  'cut',
];
const REV = '0123456789abcdef0123456789abcdef01234567';
const NAR_HASH = `sha256-${'A'.repeat(43)}=`;

/** Whether a real `nix` is on this machine: Shells says "nix is not installed" and contributes nothing without one. */
export const nixInstalled: boolean =
  Bun.which('nix') !== null ||
  existsSync('/nix/var/nix/profiles/default/bin/nix') ||
  existsSync('/run/current-system/sw/bin/nix');

/**
 * What `POST /v1/shells` then `/build` leave on disk for a package list: the item, the lock, and the environment cached under the
 * hash the lock stands on. The key is Shells' own (`buildKey` and `cacheName`, packages/plugins/shells/daemon/lib/source.ts),
 * written out here because a plugin's test reaches another package only through its contract: a change there turns this red.
 */
async function seedBuiltShell(home: string, name: string, folder: string): Promise<void> {
  const canonical = `packages\0${REV}\0${NAR_HASH}\0${name}`;
  const key = createHash('sha256')
    .update(canonical)
    .digest('base64')
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
  const lock = {
    format: 1,
    name,
    source: { kind: 'packages', packages: [name], nixpkgs: { rev: REV, narHash: NAR_HASH } },
    resolvedAt: '2026-12-23T00:00:00.000Z',
    floating: false,
  };
  await mkdir(path.join(home, 'config/shells'), { recursive: true });
  await writeFile(
    path.join(home, 'config/shells', `${name}.yaml`),
    `packages: [${name}]\nnixpkgs:\n  rev: "${REV}"\n  narHash: "${NAR_HASH}"\n`,
  );
  await mkdir(path.join(home, 'state/shells/locks'), { recursive: true, mode: 0o700 });
  await writeFile(path.join(home, 'state/shells/locks', `${name}.json`), JSON.stringify(lock), { mode: 0o600 });
  await mkdir(path.join(home, 'state/shells/cache'), { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(home, 'state/shells/cache', key),
    JSON.stringify({ PATH: folder, SHELL_MARK: 'project-shell' }),
    { mode: 0o600 },
  );
}

/** What a shell brings of its own besides the coreutils: a runtime of the same name enters it. */
export type ShellOwn = readonly ('tmux' | 'fy')[];

export interface ProjectShellRig {
  readonly daemon: FreshDaemon;
  /** The folder a shell's PATH holds. */
  folderOf(shell: string): string;
  /** Where a marker is written when the shell's own program of that name ran (`tmux` only). */
  usedMarker(shell: string, program: string): string;
  /**
   * The lines of the daemon's own log file (`<home>/logs/fyd.log`) that hold every one of `words`, once there is one. The daemon
   * writes that file a moment after it speaks, so a single look can come too early: this waits for the line, and fails with the log's end.
   */
  logged(...words: readonly string[]): Promise<readonly string[]>;
  startOn(runtime: string): Promise<{ status: number; id: string; text: string }>;
  /**
   * What the pane wrote, as `NAME=value` (NAMES and PATH included), once its signal is through: `DONE` holds the words the daemon
   * recorded for it, and is absent when the signal ended no ferret (`SIGNAL_RC` and `SIGNAL_OUT` then say what the pane's `fy` answered).
   */
  probed(id: string): Promise<Record<string, string>>;
  /** Whether the pane's program ran on after its `fy signal done`: its next line is there, or comes within two seconds. */
  wentOn(id: string): Promise<boolean>;
  stop(): Promise<void>;
}

export async function startProjectShellRig(shells: Readonly<Record<string, ShellOwn>>): Promise<ProjectShellRig> {
  let root = '';
  let probes = '';
  const folderOf = (name: string): string => path.join(root, 'shells', name, 'bin');
  const seed = async (where: { root: string; bin: string; home: string }): Promise<void> => {
    root = where.root;
    probes = path.join(root, 'probes');
    await mkdir(probes, { recursive: true });
    await writeFile(
      path.join(where.bin, 'fy'),
      `#!/bin/sh\n# An installed fy finds its daemon by the home it was installed for; this one is told which.\nFY_HOME=${where.home} exec ${process.execPath} ${path.join(ROOT, 'packages/cli/bin/fy.ts')} "$@"\n`,
      { mode: 0o755 },
    );
    const real = path.join(where.bin, 'claude-real');
    await Bun.write(real, Bun.file(path.join(where.bin, 'claude')));
    await chmod(real, 0o755);
    await writeFile(
      path.join(where.bin, 'claude'),
      `#!/bin/sh
case "\${1:-}" in --version | -v | auth) exec ${real} "$@" ;; esac
out=${probes}/"\${FY_SESSION_ID:-none}"
cfg=""; prev=""
for a in "$@"; do [ "$prev" = "--mcp-config" ] && cfg="$a"; prev="$a"; done
tools="$(sed -n 's/.*"command": *"\\([^"]*\\)".*/\\1/p' "$cfg" 2>/dev/null | head -1)"
{
  echo "PATH=$PATH"
  echo "FY=$(command -v fy)"
  echo "TOOLS=$(command -v "\${tools:-fy}")"
  echo "NAMES=$(env | cut -d= -f1 | sort | tr '\\n' ' ')"
} >"$out.tmp" 2>&1
mv "$out.tmp" "$out"
# The ferret's own done is answered at once and carried out when the pane is at rest: that it landed stands in the daemon's record. The
# file holds the answer, and that it is written shows that a program went on after the done (\`wentOn\`).
setsid sh -c 'r="$(timeout 20 fy signal done probe 2>&1)"; rc=$?; { echo "SIGNAL_RC=$rc"; echo "SIGNAL_OUT=$(printf %s "$r" | head -1)"; } >"$0.sig.tmp"; mv "$0.sig.tmp" "$0.sig"' "$out" </dev/null >/dev/null 2>&1 &
exec ${real} "$@"
`,
      { mode: 0o755 },
    );
    for (const [name, own] of Object.entries(shells)) {
      const folder = folderOf(name);
      await mkdir(folder, { recursive: true });
      for (const tool of TOOLS) {
        const found = Bun.which(tool);
        if (found !== null) await symlink(found, path.join(folder, tool)).catch(() => undefined);
      }
      for (const program of own) {
        // The shell's own tmux says it was used, then is the real one; its own fy says so and does nothing.
        const body =
          program === 'tmux'
            ? `#!/bin/sh\necho used >> ${path.join(root, 'shells', name, 'tmux.used')}\nexec ${Bun.which('tmux')} "$@"\n`
            : `#!/bin/sh\necho "the shell's own ${program}"\n`;
        await writeFile(path.join(folder, program), body, { mode: 0o755 });
      }
    }
  };

  const daemon = await startFreshDaemon({ signedInToClaude: true, seed });
  const apply = async (change: unknown): Promise<void> => {
    const staged = await daemon.call('POST', '/v1/runtimes/proposals', { change });
    expect(staged.status, `${staged.text}\n${daemon.logs().slice(-3000)}`).toBe(200);
    const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
    expect(applied.status, applied.text).toBe(200);
  };
  /** Confirms what the daemon holds for the owner (a loosening), as the owner at the machine. */
  const confirmHeld = async (prefix: string): Promise<void> => {
    const until = Date.now() + 15_000;
    for (;;) {
      const status = await daemon.call('GET', '/v1/config/status');
      const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
        item.path.startsWith(prefix),
      );
      for (const item of held)
        expect((await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag })).status).toBe(
          200,
        );
      if (held.length > 0 || Date.now() > until) return;
      await Bun.sleep(300);
    }
  };

  // A home that is not empty before its first boot is refused, so what a build leaves is written once the daemon is up.
  for (const name of Object.keys(shells)) await seedBuiltShell(daemon.home, name, folderOf(name));
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  await confirmHeld('limits');
  await apply({ kind: 'setup.import', include: ['claude-code'] });
  for (const name of Object.keys(shells)) {
    await apply({
      kind: 'runtime.put',
      name,
      credential: 'claude-you',
      profile: 'claude-starter',
      create: true,
      addAnother: true,
    });
  }
  // A shell entered by a runtime of its name is held for the owner until the owner says yes (a loosening).
  await confirmHeld('shells');

  return {
    daemon,
    folderOf,
    usedMarker: (shell, program) => path.join(root, 'shells', shell, `${program}.used`),
    logged: async (...words) => {
      const until = Date.now() + 60_000;
      let text = '';
      while (Date.now() < until) {
        text = await readFile(path.join(daemon.home, 'logs/fyd.log'), 'utf8').catch(() => '');
        const lines = text.split('\n').filter(line => words.every(word => line.includes(word)));
        if (lines.length > 0) return lines;
        await Bun.sleep(50);
      }
      throw new Error(`the daemon's log never held ${words.join(' + ')}\n${text.slice(-2000)}`);
    },
    startOn: async runtime => {
      const started = await daemon.call('POST', '/v1/ferrets', {
        folder: daemon.project,
        harness: 'claude-code',
        mode: 'interactive',
        runtime,
      });
      return { status: started.status, id: (started.json?.id as string | undefined) ?? '', text: started.text };
    },
    probed: async id => {
      const until = Date.now() + 90_000;
      while (Date.now() < until) {
        const text = await readFile(path.join(probes, id), 'utf8').catch(() => undefined);
        const signal = await readFile(path.join(probes, `${id}.sig`), 'utf8').catch(() => undefined);
        const result = (await daemon.call('GET', `/v1/ferrets/${id}/result`)).json;
        const done = result?.finished === true ? String(result.summary ?? '').trim() : undefined;
        // A done that was taken is carried out once the pane is at rest: its answer alone says nothing about the end yet.
        const refused = signal !== undefined && !signal.includes('SIGNAL_OUT=done taken');
        if (text !== undefined && (refused || done !== undefined))
          return Object.fromEntries([
            ...`${text}\n${signal ?? ''}`
              .split('\n')
              .filter(line => line.includes('='))
              .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
            ...(done === undefined ? [] : [['DONE', done]]),
          ]);
        await Bun.sleep(100);
      }
      const sock = path.join(daemon.home, 'state/terminals/tmux.sock');
      const panes = Bun.spawnSync([
        'sh',
        '-c',
        `tmux -S '${sock}' list-panes -a -F '#{pane_id} #{pane_current_command}' 2>&1; for p in $(tmux -S '${sock}' list-panes -a -F '#{pane_id}' 2>/dev/null); do tmux -S '${sock}' capture-pane -p -t $p 2>&1 | tail -8; done`,
      ]);
      const seen = Bun.spawnSync(['ls', '-la', probes]);
      throw new Error(
        `the pane of ${id} never wrote what it sees\n${seen.stdout.toString()}\n${panes.stdout.toString()}\n${daemon.logs().slice(-2000)}`,
      );
    },
    wentOn: async id => {
      await Bun.sleep(2_000);
      return existsSync(path.join(probes, `${id}.sig`));
    },
    stop: async () => await daemon.stop(),
  };
}
