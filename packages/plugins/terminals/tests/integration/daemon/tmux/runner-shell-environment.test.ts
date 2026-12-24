import { afterEach, describe, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { ChildEnvironment } from '@ferretry/core-vault/contract';
import { bunSpawn, childEnvironments } from '@ferretry/kernel/host';
import should from 'should';
import { KernelTmuxProcess } from '../../../../daemon/adapters/tmux/kernel-tmux-process.ts';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { waitFor } from '../support/wait-for.ts';

/**
 * A ferret whose environment names a PATH that does NOT hold tmux: a project shell's PATH holds its own folders (a nix shell's
 * `/nix/store/…`), and the whole environment goes to the tmux client that starts the pane. The kernel's spawn port finds a bare
 * program name on the PATH of the environment it is given, so `tmux` was not found ("Executable not found in $PATH") and no ferret
 * with a shell started; a shell that carried a `tmux` of its own would have been the program that started the server holding
 * every pane. The launch therefore starts tmux by the path the daemon's own PATH gives (`locate`).
 */
const TMUX = Bun.which('tmux');
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function world(options: { readonly locate: boolean; readonly shellTmux?: boolean }) {
  if (TMUX === null) throw new Error('tmux is required for this test and was not found');
  const root = await mkdtemp(join(tmpdir(), 'fy-shell-env-'));
  const socket = join(root, 's');
  const shellBin = join(root, 'shell-bin');
  await mkdir(shellBin);
  await symlink('/bin/sh', join(shellBin, 'sh'));
  const marker = join(root, 'shell-tmux-ran');
  if (options.shellTmux === true) {
    await writeFile(join(shellBin, 'tmux'), `#!/bin/sh\necho ran >> ${marker}\nexec ${TMUX} "$@"\n`);
    await chmod(join(shellBin, 'tmux'), 0o755);
  }
  const daemonEnvironment = { PATH: '/usr/bin:/bin', HOME: homedir() };
  // The ferret's environment as a shell launch leaves it: the shell's folder, and nothing else on PATH.
  const handle = Object.freeze({ names: ['PATH'] }) as unknown as ChildEnvironment;
  const { toolEnv, sealedEnv, managerEnv } = childEnvironments(daemonEnvironment);
  const spawn = bunSpawn(
    daemonEnvironment,
    () => ({
      open: env => (env === handle ? { PATH: shellBin, HOME: homedir() } : undefined),
      searchPathOf: () => undefined,
    }),
    toolEnv,
    sealedEnv,
    managerEnv,
  );
  const tmux = new KernelTmuxProcess(spawn, socket, TMUX);
  cleanups.push(async () => {
    await tmux.execute(['kill-server']);
    await rm(root, { recursive: true, force: true });
  });
  const runner = new TmuxRunner({
    tmux,
    spawn,
    ...(options.locate ? { locate: async (name: string) => (name === 'tmux' ? TMUX : undefined) } : {}),
    socketPath: socket,
    instantOf: () => 'then' as never,
    now: () => 'now' as never,
  });
  const launch = async (name: string) =>
    await runner.start({
      ferret: ferretId(name),
      command: ['/bin/sh', '-c', `printf '%s' "$PATH" > "${root}/${name}"`],
      cwd: fenced(root),
      env: handle,
    });
  const output = async (name: string) => {
    await waitFor(async () => (await readFile(join(root, name), 'utf8').catch(() => '')) !== '', name);
    return await readFile(join(root, name), 'utf8');
  };
  return { root, shellBin, marker, launch, output };
}

describe('a ferret whose PATH holds no tmux', () => {
  it('should start, with tmux found by the path the daemon gives, and the pane keeps the PATH it was given', async () => {
    // Arrange
    const { launch, output, shellBin } = await world({ locate: true });

    // Act
    const started = await launch('f1');

    // Assert
    should(started.ok).equal(true);
    should(await output('f1')).equal(shellBin);
  });

  it('should never run a tmux the shell carries: the server that holds the panes is the daemon’s', async () => {
    // Arrange
    const { launch, output, marker } = await world({ locate: true, shellTmux: true });

    // Act
    const started = await launch('f2');

    // Assert
    should(started.ok).equal(true);
    await output('f2');
    should(await Bun.file(marker).exists()).equal(false);
  });

  it('should not start when tmux is looked for on that PATH (the way it used to be done)', async () => {
    // Arrange
    const { launch } = await world({ locate: false });

    // Act + Assert: the kernel's spawn port rejects a program it cannot find on the environment it is given.
    await should(launch('f3')).be.rejected();
  });

  it('should run the shell’s own tmux when the PATH names it and nobody locates the daemon’s (what condition 2 forbids)', async () => {
    // Arrange
    const { launch, output, marker } = await world({ locate: false, shellTmux: true });

    // Act
    const started = await launch('f4');

    // Assert
    should(started.ok).equal(true);
    await output('f4');
    should(await Bun.file(marker).exists()).equal(true);
  });
});
