import { describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunSpawn } from '@ferretry/kernel/host';
import { KernelTmuxProcess } from '../../../../../daemon/adapters/tmux/kernel-tmux-process.ts';
import { peopleAttached } from '../../../../../daemon/lib/session/console/index.ts';
import { waitForValue } from '../../support/wait-for.ts';

/**
 * WHO HAS A FERRET'S SESSION OPEN, over a real tmux: a raw `tmux attach` client counts as a person (the Warden never types
 * into a screen a person holds), with no key pressed in it; once it detaches, nobody does. A session tmux does not know is
 * unreadable, never "nobody". The attached client is a real one: `script` gives `tmux attach` the terminal it insists on.
 */
async function world() {
  const tmux = Bun.which('tmux');
  const script = Bun.which('script');
  if (tmux === null || script === null) throw new Error('tmux and script are required for this test');
  const root = await mkdtemp(join(tmpdir(), 'fy-people-'));
  const socket = join(root, 's');
  const server = new KernelTmuxProcess(bunSpawn({ PATH: process.env.PATH ?? '/usr/bin:/bin' }), socket, tmux);
  expect((await server.execute(['new-session', '-d', '-s', 'agent', '-x', '120', '-y', '40', 'sleep 600'])).code).toBe(
    0,
  );
  const children: { kill: () => void }[] = [];
  return {
    server,
    attach: () => {
      const child = Bun.spawn([script, '-qfc', `${tmux} -S ${socket} attach -t agent`, '/dev/null'], {
        env: { ...process.env, TERM: 'xterm-256color' },
        stdin: 'pipe',
        stdout: 'ignore',
        stderr: 'ignore',
      });
      children.push({ kill: () => child.kill() });
      return child;
    },
    close: async () => {
      for (const child of children) child.kill();
      await server.execute(['kill-server']);
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe('the people attached to a session over a real tmux', () => {
  it('should count a raw tmux attach that has typed nothing, and not once it detaches', async () => {
    const subject = await world();
    try {
      expect(await peopleAttached(subject.server, 'agent')).toBe(0);

      const person = subject.attach();
      await waitForValue(
        async () => ((await peopleAttached(subject.server, 'agent')) === 1 ? true : undefined),
        'the client to attach',
      );

      person.kill();
      await waitForValue(
        async () => ((await peopleAttached(subject.server, 'agent')) === 0 ? true : undefined),
        'the client to detach',
      );
    } finally {
      await subject.close();
    }
  });

  it('should say unreadable for a session tmux does not know, never nobody', async () => {
    const subject = await world();
    try {
      expect(await peopleAttached(subject.server, 'no-such-session')).toBeUndefined();
    } finally {
      await subject.close();
    }
  });
});
