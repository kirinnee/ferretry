import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  approvedTask,
  askFirst,
  checkoutOf,
  connectedProject,
  LEAD,
  ran,
  recordThePass,
} from './support/merge-world.ts';
import { type PairedDevice, pairedDevice } from './support/paired-device.ts';
import { bootRealDaemon, FY_COMMAND, type RanFy, type RealDaemon } from './support/real-daemon.ts';
import { CI_LOG, GIT_WHO, REPO, StandInGithub } from './support/stand-in-github.ts';

/**
 * THE WHOLE ROAD A FERRET GOES WITH GITHUB, as one test: a branch, a push, a pull request linked to its task, a red CI, its log, the cure, green, the
 * merge with the owner's Yes pressed in the app, main's CI, and a task that is put back to work. Real git and its real SSH helper, a real daemon with
 * every real plugin, the real `fy`; GitHub is a stand-in over HTTP that holds a real repository, and `ssh` and `gh` reach that one only.
 */

setDefaultTimeout(180_000);

const quoted = (word: string): string => `'${word}'`;
const hub = mkdtempSync(join(tmpdir(), 'fy-road-'));
const github = new StandInGithub(hub);
let daemon: RealDaemon;
let app: PairedDevice;
let task = '';

beforeAll(async () => {
  app = await pairedDevice();
  daemon = await bootRealDaemon(
    [LEAD],
    { ...app.seed, 'stand-in-github.txt': github.url },
    {
      preload: join(import.meta.dir, 'support/stand-in-road-preload.ts'),
      // Loops is on, for the merge card's review line and the rounds a lead may run.
      workOn: 'work: on\nplugins:\n  rounds: on\n',
      background: true,
      programs: {
        // What a real ssh does for GitHub: runs the last word, git's own command, where the repositories are.
        ssh: `#!/bin/sh\nfor last in "$@"; do :; done\ncd ${quoted(hub)} && exec sh -c "$last"\n`,
        gh: github.gh,
      },
    },
  );
  expect((await daemon.call('PATCH', '/v1/security', { unlockOnOpen: false })).status).toBe(200);
  // The repository as it is before the work: one commit on main, here and on GitHub.
  await connectedProject(daemon);
  apples('apple', 'fig');
  await git('add', '.');
  await git('commit', '-q', '-m', 'Plant the apples');
  await git('push', '-q', join(hub, `${REPO}.git`), 'main');
  let topic: string;
  ({ task, topic } = await approvedTask(daemon, { '## Done when': 'merged green', '## Built check': 'merged green' }));
  // The owner's yes to the merge is part of this road: the topic says "Ask me first".
  await askFirst(daemon, topic);
});
afterAll(async () => {
  await daemon?.dispose();
  await github.stop();
  rmSync(hub, { recursive: true, force: true });
});

const apples = (...lines: readonly string[]): void =>
  writeFileSync(join(checkoutOf(daemon), 'apples.txt'), lines.join('\n'));
const good = async (done: RanFy, what: string): Promise<RanFy> => {
  expect(
    done.code,
    `${what}: ${done.err}${done.out}\nnot planned: ${github.unknown.join(', ')}\n${done.code === 0 ? '' : await daemon.warnings()}`,
  ).toBe(0);
  return done;
};
/** The ferret's git: the address is GitHub's, and every connection goes through Ferretry's helper, as a launch sets it. */
const git = async (...args: readonly string[]): Promise<RanFy> =>
  await good(
    await daemon.run(LEAD.id, ['git', ...args], checkoutOf(daemon), {
      ...GIT_WHO,
      GIT_SSH_COMMAND: [...FY_COMMAND, 'git-ssh'].map(quoted).join(' '),
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'url.git@github.com:.insteadOf',
      GIT_CONFIG_VALUE_0: 'https://github.com/',
    }),
    `git ${args.join(' ')}`,
  );
const gh = async (...args: readonly string[]): Promise<RanFy> =>
  await good(await daemon.fy(LEAD.id, ['gh', '--', ...args], checkoutOf(daemon)), `gh ${args.join(' ')}`);
/** Asks `fy` until it says `word`. */
const until = async (word: string, ...args: readonly string[]): Promise<string> => {
  let said = '';
  for (const end = Date.now() + 20_000; !said.includes(word) && Date.now() < end; await Bun.sleep(200))
    said = (await daemon.fy(LEAD.id, args, checkoutOf(daemon))).out;
  expect(said, `not planned: ${github.unknown.join(', ')}`).toContain(word);
  return said;
};
const stage = async (): Promise<string> =>
  ((await ran(daemon, LEAD.id, ['task', 'show', task, '--json'])).json as { task: { work: { stage: string } } }).task
    .work.stage;
/** The merge question, once it is there; what the command answered when it ended without one. */
const question = async (merging: Promise<RanFy>): Promise<{ id: string; askVersion: number }> => {
  for (const end = Date.now() + 15_000; Date.now() < end; await Bun.sleep(100)) {
    const answer = await daemon.call('GET', `/v1/ferrets/${LEAD.id}/agenda`);
    const { items } = JSON.parse(answer.text) as { items: { id: string; askVersion: number }[] };
    const found = items.find(item => JSON.stringify(item).includes('wants to merge'));
    if (found !== undefined) return found;
  }
  const said = await Promise.race([merging, Bun.sleep(5_000)]);
  throw new Error(`nobody was asked: ${JSON.stringify(said)} not planned: ${github.unknown.join(', ')}`);
};

it('from a branch to a merged pull request, with the owner’s one Yes', async () => {
  await ran(daemon, LEAD.id, ['task', 'stage', task, 'work', '--reason', 'started']);

  // A BRANCH, A PUSH, A PULL REQUEST LINKED TO ITS TASK.
  await git('switch', '-q', '-c', 'sort-apples');
  apples('pear', 'apple', 'fig');
  await git('commit', '-q', '-am', 'Add the pears');
  await git('push', '-q', '-u', 'origin', 'HEAD');
  expect(github.sha('sort-apples')).toBe((await git('rev-parse', 'HEAD')).out.trim());
  writeFileSync(join(checkoutOf(daemon), 'body.md'), '- pears\n- in order');
  const made = await gh('pr', 'create', '--head', 'sort-apples', '--title', 'Add the pears', '--body-file', 'body.md');
  const address = made.out.trim();
  expect(address).toEndWith('/pull/12');
  expect(github.pulls[0]?.body).toBe('- pears\n- in order');
  await ran(daemon, LEAD.id, ['task', 'link', task, '--pr', address]);

  // RED: what fails, its log, the cure.
  await until('CI: failing', 'pr', 'status');
  const run = /\t([0-9]+)\n$/u.exec((await gh('run', 'list', '--branch', 'sort-apples')).out)?.[1] ?? '';
  expect((await gh('run', 'view', run, '--log-failed')).out).toContain(CI_LOG);
  apples('apple', 'fig', 'pear');
  await git('commit', '-q', '-am', 'Put the pears in order');
  await git('push', '-q');

  // GREEN, AND MERGED BY ONE PRESS OF THE OWNER: main stays as it is until then.
  await until('CI: passing', 'pr', 'status');
  await recordThePass(daemon, task, github.sha('sort-apples') ?? '');
  const before = github.sha('main');
  const merging = daemon.fy(LEAD.id, ['gh', '--', 'pr', 'merge', '12', '--squash'], checkoutOf(daemon));
  const { id, askVersion } = await question(merging);
  expect(github.sha('main')).toBe(before);
  // As the app answers: with the version it was shown.
  const yes = { action: 'resolve', id, askVersion, response: { kind: 'multiple-choice', choice: 'Yes' } };
  expect((await app.call(daemon, 'POST', `/v1/ferrets/${LEAD.id}/agenda`, yes)).status).toBe(200);
  // A call that had stopped waiting is run again, as its sentence says.
  const merged = await merging;
  if (merged.err.includes('Still waiting')) await gh('pr', 'merge', '12', '--squash');
  else await good(merged, 'gh pr merge');
  expect(github.git('show', 'main:apples.txt')).toBe('apple\nfig\npear');

  // MAIN'S CI. The merge moves nothing: the story of the task says so, and its lead says where it stands.
  await until(`main: CI passes (${(github.sha('main') ?? '').slice(0, 7)})`, 'project', 'status');
  await until('merged: its lead says where the task stands now', 'task', 'show', task);
  expect(await stage()).toBe('work');
  await ran(daemon, LEAD.id, ['task', 'stage', task, 'built', '--reason', 'merged, and main is green']);
  expect(await stage()).toBe('built');

  // PUT BACK TO WORK: the merge of before never pushes it forward again, however often the board looks.
  await ran(daemon, LEAD.id, ['task', 'stage', task, 'work', '--reason', 'the figs are missing']);
  const looks = github.boardLooks;
  for (const end = Date.now() + 15_000; github.boardLooks < looks + 3 && Date.now() < end; ) await Bun.sleep(100);
  expect(github.boardLooks).toBeGreaterThanOrEqual(looks + 3);
  expect(await stage()).toBe('work');
});
