import { createHash } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect } from 'bun:test';
import { bootRealDaemon } from './real-daemon.ts';

/** Launched in a mode that asks before it runs a command. */
export const ASKS = 'mwbn0201-5e55c4ee';
/** Nobody can say how this one was launched. */
export const UNKNOWN = 'mwbn0202-5e55c4ee';
const FOLDER = 'user-home/orchard';
export const NOT_YET = "NOT WATCHING YET: it waits for the owner's yes";

/** A real daemon with these two ferrets in one folder of files, one of them a secret and one a link to it. */
export async function lookWorld(harness: 'claude-code' | 'codex' = 'claude-code') {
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
  const daemon = await bootRealDaemon(
    [
      { id: ASKS, mode: 'interactive', runtime: 'garden', folder: FOLDER },
      { id: UNKNOWN, mode: 'interactive', runtime: 'garden', folder: FOLDER },
    ],
    {
      'config/logins/claude-you.yaml': `harness: ${harness}\nstore: ferretry\n`,
      'config/profiles/default.yaml': 'contents: []\n',
      'config/runtimes/garden.yaml': 'login: claude-you\nprofile: default\n',
      'config/harness-claude-code.yaml': 'permissionMode: skip\nchannels: false\n',
      [`state/claude-code/launch-settings/${ASKS}.json`]: JSON.stringify(launched),
    },
    { workOn: true, background: true },
  );
  const folder = join(dirname(daemon.home), FOLDER);
  mkdirSync(join(folder, 'logs'), { recursive: true });
  writeFileSync(join(folder, 'logs/shop.txt'), 'the shop is open\n');
  writeFileSync(join(folder, '.env'), 'SHOP=open\n');
  symlinkSync('../.env', join(folder, 'logs/plain.txt'));
  const on = await daemon.fy('owner', ['board', 'on', '--project', 'Unfiled']);
  if (on.code !== 0) throw new Error(on.err);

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
    const probe = [
      '--probe',
      kind,
      '--target',
      target,
      '--every',
      '30',
      '--rule',
      'not-contains:open',
      '--wake',
      ferret,
    ];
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
  return { start, checked, dispose: async () => await daemon.dispose() };
}
