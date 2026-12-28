import { END_ORDER } from '@ferretry/std';
import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunSpawn } from '../../../host/adapters/process.ts';
import { childEndsBefore, daemonEndsLast, type EndOrderHost } from '../../../host/adapters/end-order.ts';

/** A computer with one number per process; `written` is every write, in order. */
function computer(numbers: Readonly<Record<string, string>>, platform = 'linux') {
  const written: [string, string][] = [];
  const host: EndOrderHost = {
    platform,
    read: path => {
      const text = numbers[path];
      if (text === undefined) throw new Error('ENOENT');
      return text;
    },
    write: (path, text) => void written.push([path, text]),
  };
  return { host, written };
}
const SELF = '/proc/self/oom_score_adj';

test('the daemon lowers its own number to 100, and never raises it', () => {
  const underSystemd = computer({ [SELF]: '200\n' });
  daemonEndsLast(underSystemd.host);
  expect(underSystemd.written).toEqual([[SELF, '100']]);
  // Started by hand from a shell it stands at 0: 100 would make it worse.
  for (const number of ['0\n', '100\n', '-500\n']) {
    const byHand = computer({ [SELF]: number });
    daemonEndsLast(byHand.host);
    expect(byHand.written).toEqual([]);
  }
});

test('a child is only ever raised', () => {
  const { host, written } = computer({ '/proc/7/oom_score_adj': '100', '/proc/8/oom_score_adj': '1000' });
  childEndsBefore(7, END_ORDER.ferret, host);
  childEndsBefore(8, END_ORDER.ferret, host);
  expect(written).toEqual([['/proc/7/oom_score_adj', '800']]);
});

test('nothing here can fail a start: another system, a number that is no number, a child that is gone, a refused write', () => {
  const mac = computer({ [SELF]: '200' }, 'darwin');
  daemonEndsLast(mac.host);
  expect(mac.written).toEqual([]);
  const odd = computer({ [SELF]: 'x' });
  daemonEndsLast(odd.host);
  expect(odd.written).toEqual([]);
  expect(() => childEndsBefore(9, 800, computer({}).host)).not.toThrow();
  const refused: EndOrderHost = {
    ...computer({ [SELF]: '200' }).host,
    write: () => {
      throw new Error('EACCES');
    },
  };
  expect(() => daemonEndsLast(refused)).not.toThrow();
});

const NUMBER = 'sleep 0.5; cat /proc/self/oom_score_adj';
const spawn = bunSpawn({ PATH: process.env.PATH ?? '/usr/bin:/bin' });

test.skipIf(process.platform !== 'linux')(
  'a real child of the daemon, and what that child starts, stands at 800',
  async () => {
    const ran = await spawn.run('sh', ['-c', `${NUMBER}; sh -c 'cat /proc/self/oom_score_adj'`]);
    expect(ran.stdout.trim().split('\n')).toEqual(['800', '800']);
    const child = spawn.start('sh', ['-c', NUMBER]);
    expect((await new Response(child.stdout).text()).trim()).toBe('800');
  },
);

test.skipIf(process.platform !== 'linux')(
  'tmux keeps the number it was born with: the server that holds every ferret must not be ended before them',
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'fy-end-order-'));
    try {
      const tmux = join(folder, 'tmux');
      await writeFile(tmux, `#!/bin/sh\n${NUMBER}\n`, { mode: 0o755 });
      const mine = (await readFile(SELF, 'utf8')).trim();
      expect((await spawn.run(tmux, [])).stdout.trim()).toBe(mine);
      const child = spawn.start(tmux, []);
      expect((await new Response(child.stdout).text()).trim()).toBe(mine);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
);
