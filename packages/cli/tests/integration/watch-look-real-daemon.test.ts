import { createHash } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A LOOK AT A FILE OR A PAGE STARTS BY ITSELF, A COMMAND ONLY UNDER ITS FERRET'S OWN PERMISSION, over a real daemon with the real `fy`. `asks` was launched in a mode that
 * asks before it runs a command; of `unknown` nobody can say how it was launched. The daemon really makes the checks here.
 */
setDefaultTimeout(150_000);
const ASKS = 'mwbn0201-5e55c4ee';
const UNKNOWN = 'mwbn0202-5e55c4ee';
const FOLDER = 'user-home/orchard';
const NOT_YET = "NOT WATCHING YET: it waits for the owner's yes";
let daemon: RealDaemon;
let folder = '';

beforeAll(async () => {
  const other = '0'.repeat(64);
  const launched = {
    format: 1,
    runtime: 'garden',
    sections: {
      'permission-mode': createHash('sha256').update('"auto"').digest('hex'),
      'fixed-layer': other,
      settings: other,
      hooks: other,
    },
  };
  daemon = await bootRealDaemon(
    [
      { id: ASKS, mode: 'interactive', runtime: 'garden', folder: FOLDER },
      { id: UNKNOWN, mode: 'interactive', runtime: 'garden', folder: FOLDER },
    ],
    {
      'config/logins/claude-you.yaml': 'harness: claude-code\nstore: ferretry\n',
      'config/profiles/default.yaml': 'contents: []\n',
      'config/runtimes/garden.yaml': 'login: claude-you\nprofile: default\n',
      'config/harness-claude-code.yaml': 'permissionMode: skip\nchannels: false\n',
      [`state/claude-code/launch-settings/${ASKS}.json`]: JSON.stringify(launched),
    },
    { workOn: true, background: true },
  );
  folder = join(dirname(daemon.home), FOLDER);
  mkdirSync(join(folder, 'logs'), { recursive: true });
  writeFileSync(join(folder, 'logs/shop.txt'), 'the shop is open\n');
  writeFileSync(join(folder, '.env'), 'SHOP=open\n');
  symlinkSync('../.env', join(folder, 'logs/plain.txt'));
  const on = await daemon.fy('owner', ['board', 'on', '--project', 'Unfiled']);
  if (on.code !== 0) throw new Error(on.err);
});
afterAll(async () => await daemon?.dispose());

const start = async (ferret: string, title: string, kind: string, target: string) => {
  const made = await daemon.fy(ferret, [
    ...['task', 'new', title, '--kind', 'chore', '--ask', `Please watch this: ${title}.`],
    ...['--ask-source', 'the owner', '--assignee', ferret, '--json'],
  ]);
  expect(made.code, made.err).toBe(0);
  const task = (made.json as { task: { id: string } }).task.id;
  const triaged = await daemon.fy(ferret, [
    'task',
    'triage',
    task,
    '--kind',
    'watch',
    '--size',
    'tiny',
    '--risk',
    'low',
  ]);
  expect(triaged.code, triaged.err).toBe(0);
  const probe = ['--probe', kind, '--target', target, '--every', '30', '--rule', 'not-contains:open', '--wake', ferret];
  const ran = await daemon.fy(ferret, ['watch', 'start', task, ...probe]);
  expect(ran.code, ran.err).toBe(0);
  return { task, out: ran.out, last: ran.out.trimEnd().split('\n').at(-1) ?? '' };
};
/** The watch as soon as the daemon has checked it once. */
const checked = async (task: string) => {
  for (;;) {
    const row = (await daemon.fy('owner', ['watch', 'show', task, '--json'])).json as {
      stats: { checks: number; failuresInARow: number };
      recent: { outcome: string }[];
    };
    if (row.stats.checks > 0) return row;
    await Bun.sleep(1000);
  }
};

describe('a watch of a ferret that may not run anything unasked', () => {
  it('looks at a file of its own folder at once, and the daemon reads it', async () => {
    const file = await start(ASKS, 'The fountain in the garden', 'file', 'logs/shop.txt');
    expect(file.last).toStartWith('WATCHING until ');
    expect((await checked(file.task)).stats).toMatchObject({ failuresInARow: 0 });
  });

  it('never reads a secret behind a plain name: the check fails, with the text nowhere', async () => {
    const link = await start(ASKS, 'The lamps by the gate', 'file', 'logs/plain.txt');
    const row = await checked(link.task);
    expect(row.stats.failuresInARow).toBeGreaterThan(0);
    expect(JSON.stringify(row)).not.toContain('SHOP');
  });

  it('starts a public page, and asks for a secret file, for this machine and for a command', async () => {
    expect((await start(ASKS, 'The bakery round the corner', 'http', 'https://example.com/shop')).last).toStartWith(
      'WATCHING until ',
    );
    expect((await start(ASKS, 'The kettle in the kitchen', 'file', '.env')).last).toBe(NOT_YET);
    expect((await start(ASKS, 'The harbour at low tide', 'http', 'http://127.0.0.1:9/shop')).last).toBe(NOT_YET);
    const command = await start(ASKS, 'The library on Sunday', 'command', 'true');
    expect(command.last).toBe(NOT_YET);
    expect(command.out).not.toContain('restarted');
  });

  it('of an unknown launch: a file starts, a command asks and names the restart that helps', async () => {
    expect((await start(UNKNOWN, 'The tower on the hill', 'file', 'logs/shop.txt')).last).toStartWith(
      'WATCHING until ',
    );
    const command = await start(UNKNOWN, 'The meadow after rain', 'command', 'true');
    expect(command.last).toBe(NOT_YET);
    expect(command.out).toContain('Once the ferret was restarted, such a watch starts by itself.');
  });
});
