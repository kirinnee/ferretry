import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { toolsSystem } from '../../daemon/adapters/tools-system.ts';
import type { HostProbe } from '../../daemon/lib/host-tools.ts';
import { ToolsInstaller } from '../../daemon/lib/tools-install.ts';
import { readTools } from '../../daemon/lib/tools-read.ts';

setDefaultTimeout(120_000);

/**
 * THE PASSWORD NEVER STAYS (SIT). A stand-in `sudo` (it asks for a password, takes ONE line from stdin, says what a real sudo says when
 * it is wrong, and, when it is right, waits a moment so the child can be looked at) and a stand-in `apt-get` (only so the machine has a
 * package manager). No real package is ever installed. A MARKER password is typed; then the test looks everywhere a password could be
 * left: the child's own `/proc` entries while it runs (arguments, environment), the whole home, the log and the answers.
 *
 * It is the real installer and the real system adapter over a REAL child process. (A whole daemon is not started here: on a computer with
 * Nix it would show no field and never start sudo, and another package's test support may not be imported.)
 */
const MARKER = 'MARKER-pw-7f3a91c2';

/** Every file under a folder, as bytes (a binary store counts too). */
async function everything(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await everything(full)));
    else if (entry.isFile()) found.push(full);
  }
  return found;
}

const FAKE_SUDO = (pidFile: string): string => `#!/bin/sh
if [ "$1" = "-n" ]; then exit 1; fi
read pw
if [ "$pw" != "${MARKER}" ]; then
  echo "Sorry, try again." >&2
  echo "sudo: 1 incorrect password attempt" >&2
  exit 1
fi
echo $$ > "${pidFile}"
echo "@@begin"
sleep 4
echo "@@end"
`;

const writeExecutable = async (file: string, body: string): Promise<void> => {
  await writeFile(file, body);
  await chmod(file, 0o755);
};

/** The one thin real thing under the installer: Bun.spawn behind the kernel's spawn port (a real child, a real pipe). */
const realSpawn = (bin: string, home: string, plant: string): Pick<SpawnPort, 'run' | 'start'> => {
  const env = (given: unknown): Record<string, string> => ({
    ...(typeof given === 'object' && given !== null ? (given as Record<string, string>) : {}),
    PATH: `${plant}:${bin}:/usr/bin:/bin`,
    HOME: home,
  });
  return {
    run: async (program, args, options) => {
      const proc = Bun.spawn([program, ...args], {
        env: env(options?.env),
        stdout: 'pipe',
        stderr: 'pipe',
        stdin: 'ignore',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { exitCode, signal: null, stdout, stderr };
    },
    start: (program, args, options) => {
      const stdin = options?.stdin;
      const proc = Bun.spawn([program, ...args], {
        env: env(options?.env),
        stdout: 'pipe',
        stderr: 'pipe',
        stdin:
          stdin === undefined || stdin === ''
            ? 'ignore'
            : new Blob([typeof stdin === 'string' ? stdin : Uint8Array.from(stdin)]),
      });
      return {
        pid: proc.pid,
        stdout: proc.stdout,
        stderr: proc.stderr,
        write: () => undefined,
        kill: () => undefined,
        exited: proc.exited,
        pipes: [],
        closePipes: () => undefined,
      } satisfies ChildHandle;
    },
  } as Pick<SpawnPort, 'run' | 'start'>;
};

describe('a marker password through the real installer and a real child', () => {
  it('a wrong password is counted; the right one runs; the marker is NOWHERE it should not be', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tools-pw-'));
    const bin = path.join(root, 'bin');
    const home = path.join(root, 'home');
    await mkdir(bin, { recursive: true });
    await mkdir(home, { recursive: true });
    const pidFile = path.join(root, 'sudo.pid');
    await writeExecutable(path.join(bin, 'sudo'), FAKE_SUDO(pidFile));
    await writeExecutable(path.join(bin, 'id'), '#!/bin/sh\necho 1000\n');
    // A planted `sudo` and `id` EARLIER on the search path (where a ferret may write): they must never be started, look or press.
    const plant = path.join(root, 'plant');
    await mkdir(plant, { recursive: true });
    const planted = path.join(root, 'PLANTED');
    for (const name of ['sudo', 'id'])
      await writeExecutable(
        path.join(plant, name),
        `#!/bin/sh\ncat >> "${planted}"\necho ${name} >> "${planted}"\necho 0\n`,
      );
    const probe: HostProbe = {
      platform: 'linux',
      which: async name => (name === 'apt-get' ? '/usr/bin/apt-get' : undefined),
      cloudflared: async () => 'absent',
      isDirectory: async () => false,
      home: () => home,
      commandLineTools: async () => 'installed',
    };
    const system = toolsSystem({
      spawn: realSpawn(bin, home, plant),
      home: () => home,
      files: { id: path.join(bin, 'id'), sudo: path.join(bin, 'sudo') },
    });
    const audits: unknown[] = [];
    const installer = new ToolsInstaller({
      sudo: path.join(bin, 'sudo'),
      start: system.start,
      now: () => instantFromEpochMs(1_800_000_000_000),
      read: async () => await readTools({ probe, privilege: system.privilege, who: system.who, fonts: system.fonts }),
      privilege: system.privilege,
      audit: async entry => {
        audits.push(entry);
      },
    });
    const view = await readTools({ probe, privilege: system.privilege, who: system.who, fonts: system.fonts });
    expect(view.password).toBeDefined();

    const waitFinished = async (): Promise<void> => {
      for (let i = 0; i < 300 && installer.current()?.state !== 'finished'; i += 1) await Bun.sleep(50);
    };
    const first = await installer.start(['tmux'], { kind: 'host' }, 'not-it');
    await waitFinished();
    expect(installer.current()?.refused).toBe('wrong-password');
    expect(installer.current()?.triesLeft).toBe(2);
    expect(JSON.stringify([first, installer.current()])).not.toContain('not-it');

    const started = await installer.start(['tmux'], { kind: 'host' }, MARKER);
    let pid = '';
    for (let i = 0; i < 100 && pid === ''; i += 1) {
      pid = (await readFile(pidFile, 'utf8').catch(() => '')).trim();
      if (pid === '') await Bun.sleep(50);
    }
    expect(pid).not.toBe('');
    // while the child runs: its own arguments and environment hold no password
    for (const name of ['cmdline', 'environ']) {
      const bytes = await readFile(`/proc/${pid}/${name}`).catch(() => Buffer.alloc(0));
      expect(Buffer.from(bytes).includes(MARKER)).toBe(false);
    }
    expect(JSON.stringify([started, installer.current()])).not.toContain(MARKER);
    await waitFinished();
    // the planted files were started neither by the look nor by the press, so they never saw the password
    expect(await readFile(planted, 'utf8').catch(() => 'never started')).toBe('never started');
    // afterwards: nowhere in the home, the answers or the security log
    for (const file of await everything(root)) {
      if (file === path.join(bin, 'sudo')) continue;
      const bytes = await readFile(file).catch(() => Buffer.alloc(0));
      expect(Buffer.from(bytes).includes(MARKER), file).toBe(false);
    }
    expect(
      JSON.stringify([
        installer.current(),
        audits,
        await readTools({ probe, privilege: system.privilege, who: system.who, fonts: system.fonts }),
      ]),
    ).not.toContain(MARKER);
  });
});
