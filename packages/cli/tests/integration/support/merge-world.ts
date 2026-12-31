import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { HEAD, NUMBER, REPO } from './merge-names.ts';
import type { RealDaemon } from './real-daemon.ts';

/** WHAT A REAL DAEMON HOLDS WHEN A LEAD MAY MERGE A PULL REQUEST, made with the real `fy` and the real routes. Made-up names only; no `gh` is ever run. */
const PULL = `https://github.com/${REPO}/pull/${String(NUMBER)}`;
const FITS = { '## Fits with the open work': 'nothing fits: apples of their own' };
const PLAN: Readonly<Record<string, string>> = {
  '## Done when': '- G1: the apples are sorted',
  '## Built check': '- run: true (proves G1)',
};
const ITEM = (topic: string): string => `type: got-it
topic: ${topic}
title: Sort the apples
overview:
  - {label: You wanted, text: "The apples lie in one heap."}
now: |
  Nothing is sorted yet.
tabs: not-needed
after: I sort them.
`;

/** The lead of the pull request, and the folder it works in: a project lies in the person's own home. */
export const LEAD = { id: 'fx-lead', mode: 'auto', folder: 'user-home/orchard' } as const;
export const checkoutOf = (daemon: RealDaemon): string => join(dirname(daemon.home), LEAD.folder);

/** Runs `fy` and fails the test with its words when it did not do it. */
export const ran = async (daemon: RealDaemon, who: string, args: readonly string[]) => {
  const done = await daemon.fy(who, args);
  expect(done.code, `fy ${args.join(' ')} (as ${who}): ${done.err}${done.out}`).toBe(0);
  return done;
};
const asked = async (daemon: RealDaemon, method: string, path: string, body?: unknown): Promise<string> => {
  const answer = await daemon.call(method, path, body);
  expect(answer.status, `${method} ${path}: ${answer.text}`).toBeLessThan(300);
  return answer.text;
};

/** The lead's folder is a checkout of the repository, and a project that uses the made-up account. */
export async function connectedProject(daemon: RealDaemon): Promise<string> {
  const folder = checkoutOf(daemon);
  for (const args of [
    ['init', '-q', '-b', 'main'],
    ['remote', 'add', 'origin', `https://github.com/${REPO}.git`],
  ]) {
    const git = Bun.spawnSync({ cmd: ['git', ...args], cwd: folder });
    expect(git.exitCode, git.stderr.toString()).toBe(0);
  }
  // A token of the right shape that is nobody's, never written down as one word.
  const token = `ghp_${'x'.repeat(36)}`;
  const account = JSON.parse(await asked(daemon, 'POST', '/v1/git-accounts/github/token', { token })) as {
    accountId: string;
  };
  const made = JSON.parse(await asked(daemon, 'POST', '/v1/projects', { kind: 'existing-folder', path: folder })) as {
    project?: { id: string };
    id?: string;
  };
  const id = made.project?.id ?? made.id ?? '';
  await asked(daemon, 'PUT', `/v1/projects/${id}/accounts`, { accounts: [account.accountId] });
  // Finds the checkout and its remote.
  expect(await asked(daemon, 'GET', `/v1/projects/${id}/repos`)).toContain(REPO);
  await ran(daemon, 'owner', ['board', 'on', '--project', id]);
  return id;
}

/**
 * THE JUDGE'S PASS, as Loops keeps it when a run ends `passed` (`judged.ts`): the run, its closed round on this head, and the recorded decision.
 * Written into Loops' own tables, because the rounds that write it start real agents. A column that goes or is renamed fails here, loudly.
 */
export async function recordThePass(daemon: RealDaemon, task: string, head: string): Promise<void> {
  const lead = LEAD.id;
  const shown = (await ran(daemon, 'owner', ['task', 'show', task, '--json'])).json as {
    task: { work: { spec: { version: number; markdown: string } } };
  };
  // The approved spec as the judge named it (`boardAdapter`): its version and its text.
  const { version, markdown } = shown.task.work.spec;
  const spec = `${String(version)}:${createHash('sha256').update(markdown).digest('hex')}`;
  const at = Date.now();
  const db = new Database(join(daemon.home, 'state/loops/loops.sqlite'));
  try {
    db.run('PRAGMA busy_timeout = 5000');
    const config = { folder: checkoutOf(daemon), runtimes: { builder: 'build', reviewers: ['check'] } };
    const pass = { type: 'pass', sha: head, spec, unverified: 0, pr: PULL };
    db.transaction(() => {
      db.run(
        `INSERT INTO round_runs (task, project, lead, state, config, started_at, ended_at, generation) VALUES (?, 'orchard', ?, 'passed', ?, ?, ?, 1)`,
        [task, lead, JSON.stringify(config), at, at],
      );
      db.run(
        `INSERT INTO rounds (task, n, head_sha, state, started_at, ended_at, generation, spec_digest) VALUES (?, 1, ?, 'closed', ?, ?, 1, ?)`,
        [task, head, at, at, spec],
      );
      db.run(
        `INSERT INTO round_outbox (task, generation, round, visit, kind, terminal, recipient, message, noted, sent, done, created_at) VALUES (?, 1, 1, 1, 'pass', 1, ?, ?, 1, 1, 1, ?)`,
        [task, lead, JSON.stringify(pass), at],
      );
    })();
  } finally {
    db.close();
  }
}

/** The lead's own topic, and a task on it with the owner's yes to its plan. `said`: what its spec says, by heading. */
export async function approvedTask(
  daemon: RealDaemon,
  said: Readonly<Record<string, string>>,
): Promise<{ readonly topic: string; readonly task: string }> {
  const lead = LEAD.id;
  const file = async (name: string, text: string): Promise<string> => {
    const path = join(dirname(daemon.home), name);
    await writeFile(path, text);
    return path;
  };
  const words = 'title: Apples\npremise: The apples need an order.\ntabs: []\n';
  const topicMade = await ran(daemon, lead, ['topic', 'new', '--file', await file('topic.yaml', words)]);
  const topic = /#(T[1-9][0-9]*)\b/u.exec(topicMade.out)?.[1] ?? '';
  const raised = await ran(daemon, lead, ['agenda', 'add', '--file', await file('item.yaml', ITEM(topic))]);
  const item = /\b(A[1-9][0-9]*)\b/u.exec(raised.out)?.[1] ?? '';
  // A task made for an item of a topic is on that topic.
  const wish = ['--kind', 'feature', '--ask', 'Please sort the apples.', '--ask-source', 'https://example.test/apples'];
  const made = await ran(daemon, lead, ['task', 'new', 'Sort apples', ...wish, '--thread', item, '--new', '--json']);
  const task = (made.json as { task: { id: string } }).task.id;
  const sized = ['--kind', 'make', '--size', 'small', '--risk', 'low'];
  await ran(daemon, lead, ['task', 'triage', task, ...sized]);
  await ran(daemon, 'owner', ['task', 'stage', task, 'spec', '--reason', 'triaged']);
  const template = (await ran(daemon, lead, ['task', 'spec', '--template', 'make'])).out.split('\n');
  const plan = template.flatMap(line =>
    line.startsWith('## ') ? [line, { ...FITS, ...said }[line] ?? 'said', ''] : [line],
  );
  await ran(daemon, lead, ['task', 'spec', task, '--file', await file('plan.md', plan.join('\n'))]);
  await ran(daemon, 'owner', ['task', 'approve', task]);
  return { topic, task };
}

/** The owner writes "Ask me first" on a topic: from then on the lead's merge of its pull requests is asked of him. */
export const askFirst = async (daemon: RealDaemon, topic: string): Promise<void> => {
  await ran(daemon, 'owner', ['topic', 'autonomy', topic, 'ask']);
};

/** Such a task with the pull request linked and the judge's pass on its head. Answers the topic (`T1`). */
export async function readyToMerge(daemon: RealDaemon): Promise<string> {
  const lead = LEAD.id;
  await connectedProject(daemon);
  const { topic, task } = await approvedTask(daemon, PLAN);
  await ran(daemon, lead, ['task', 'link', task, '--pr', PULL]);
  const shown = (await ran(daemon, 'owner', ['task', 'show', task, '--json'])).json as {
    task: { work: { topic: { id: string } } };
  };
  expect(shown.task.work.topic.id).toBe(topic.replace('T', 'A'));
  await recordThePass(daemon, task, HEAD);
  return topic;
}
