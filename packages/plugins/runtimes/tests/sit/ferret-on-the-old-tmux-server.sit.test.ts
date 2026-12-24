import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { type ProjectShellRig, startProjectShellRig } from '../support/project-shell-rig.ts';

setDefaultTimeout(240_000);

/**
 * AN ORDINARY FERRET AFTER AN UPDATE (SIT). The private tmux server of the build before an update is still alive when the new
 * build starts (it holds the ferrets that were running). The new build now starts tmux by an absolute path it looked up itself,
 * for EVERY ferret: that must still reach THAT server (same socket), never start a second one. No project shell is involved.
 * One daemon, one boot. The old build's server is made here the way it was made: a plain `tmux -S <socket>` on the machine's own
 * socket, before the daemon starts a ferret.
 *
 * THE GUARD is the socket-file row: a build that put its ferrets on any other socket would leave a second `*.sock` beside the
 * old one (shown red once with the socket renamed). The PID row only says the old server stayed alive and was not replaced: it asks
 * the old socket, so it stays green even then, and it is not what protects the update.
 */
let rig: ProjectShellRig;
let socket: string;
const server = { before: '', after: '' };
let sessionsAfter: string[] = [];
let socketFiles: string[] = [];
const ferrets: Record<string, string>[] = [];

function tmux(...args: string[]): string {
  const run = Bun.spawnSync(['tmux', '-S', socket, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return run.stdout.toString().trim();
}

beforeAll(async () => {
  rig = await startProjectShellRig({});
  socket = path.join(rig.daemon.home, 'state/terminals/tmux.sock');
  // The build before: its server is up, holding one session of its own.
  Bun.spawnSync(['mkdir', '-p', path.dirname(socket)]);
  expect(Bun.spawnSync(['tmux', '-S', socket, 'new-session', '-d', '-s', 'build-before', 'sleep 3600']).exitCode).toBe(
    0,
  );
  server.before = tmux('display-message', '-p', '#{pid}');
  // The update: the new build starts two ordinary ferrets (Claude Code's stand-in, no project shell).
  for (let i = 0; i < 2; i++) {
    const started = await rig.startOn('claude-starter');
    expect(started.status, `${started.text}\n${rig.daemon.logs().slice(-1500)}`).toBe(201);
    ferrets.push(await rig.probed(started.id));
  }
  server.after = tmux('display-message', '-p', '#{pid}');
  sessionsAfter = tmux('list-sessions', '-F', '#{session_name}').split('\n').filter(Boolean);
  socketFiles = (await readdir(path.dirname(socket))).filter(name => name.endsWith('.sock'));
});

afterAll(async () => {
  tmux('kill-server');
  await rig?.stop();
});

describe('an ordinary ferret on the tmux server of the build before (SIT)', () => {
  it('both ferrets started and said they were done', () => {
    expect(ferrets).toHaveLength(2);
    for (const seen of ferrets) expect(seen.SIGNAL_RC, seen.SIGNAL_OUT).toBe('0');
  });

  it('the old server stayed alive: the same PID, and the old build’s own session is still in it', () => {
    expect(server.before).toMatch(/^\d+$/u);
    expect(server.after).toBe(server.before);
    expect(sessionsAfter).toContain('build-before');
  });

  it('THE GUARD: there is no second server, one socket file on the machine', () => {
    expect(socketFiles).toEqual(['tmux.sock']);
  });
});
