import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { HEAD, NUMBER, REPO } from './support/merge-names.ts';
import { checkoutOf, LEAD, readyToMerge } from './support/merge-world.ts';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * TOPICS OFF TAKES THE RIGHT TO MERGE AWAY, on a real daemon with every real plugin: the owner said "keep going on its own" on the topic, the judge
 * passed the commit, and the lead asks Git accounts to merge. With Topics on for that ferret the topic's word lets it; with Topics off the
 * SAME command waits for the owner, and nothing merges without their yes. GitHub is a stand-in and `gh` is never started: the command names another
 * commit than the pull request is at, which is looked at only AFTER the topic's word has said yes (`gh-runner.ts`), so each answer says how far the
 * merge came.
 */

setDefaultTimeout(180_000);

const SWITCH = `/v1/ferrets/${LEAD.id}/topics-mode`;
/** Said only when the topic's word allowed the merge: an owner's yes never compares the commit, and a refusal comes before it. */
const PAST_CONSENT = 'The PR head changed from the commit you named with --match-head-commit';
const MERGE = ['pr', 'merge', String(NUMBER), '--squash', '--match-head-commit', 'b'.repeat(40)];
/** The same merge by the API: it never asks the owner, and says at once why the topic's word does not cover it. */
const API_MERGE = ['api', '-X', 'PUT', `repos/${REPO}/pulls/${String(NUMBER)}/merge`, '-f', `sha=${HEAD}`];

let daemon: RealDaemon;
let topic: string;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [LEAD],
    {},
    {
      preload: join(import.meta.dir, 'support/stand-in-github-preload.ts'),
      workOn: 'work: on\nplugins:\n  loops: on\n',
    },
  );
  topic = await readyToMerge(daemon);
});
afterAll(async () => await daemon?.dispose());

/** What Git accounts answers the ferret's `gh`. */
const gh = async (argv: readonly string[]): Promise<{ refused?: string }> => {
  const answer = await daemon.call(
    'POST',
    '/v1/git-accounts/gh/run',
    { argv, cwd: checkoutOf(daemon) },
    { authorization: `Bearer ${daemon.tokenOf(LEAD.id)}`, 'x-fy-request-id': crypto.randomUUID() },
  );
  expect(answer.status, answer.text).toBe(200);
  return JSON.parse(answer.text) as { refused?: string };
};
const press = async (enabled: boolean, headers = {}): Promise<number> =>
  (await daemon.call('PATCH', SWITCH, { enabled }, headers)).status;
/** The merge questions that wait for the owner. */
const questions = async (): Promise<string[]> => {
  const read = await daemon.fy('owner', ['agenda', 'ls', '--session', LEAD.id, '--json']);
  expect(read.code, read.err).toBe(0);
  const { items } = read.json as { items: { id: string; subject?: string }[] };
  return items.filter(item => JSON.stringify(item).includes('wants to merge')).map(item => item.id);
};

describe('a lead whose topic the owner let run on its own', () => {
  it('is not let through before the owner said so, and is after, while its Topics are on', async () => {
    expect((await gh(API_MERGE)).refused).toContain('topic run on its own');
    const said = await daemon.fy('owner', ['topic', 'autonomy', topic, 'own']);
    expect(said.code, said.err).toBe(0);
    expect((await gh(MERGE)).refused).toContain(PAST_CONSENT);
    expect(await questions()).toEqual([]);
  });

  it('with its Topics off the same merge waits for the owner, and ends when they put the question away; on again it is let through', async () => {
    expect(await press(false)).toBe(200);
    // It cannot give itself the right back.
    expect(await press(true, { authorization: `Bearer ${daemon.tokenOf(LEAD.id)}` })).toBe(403);
    const merging = gh(MERGE);
    let open: string[] = [];
    for (const until = Date.now() + 15_000; open.length === 0 && Date.now() < until; await Bun.sleep(100))
      open = await questions();
    expect(open).toHaveLength(1);
    const away = await daemon.fy('owner', ['agenda', 'dismiss', open[0] ?? '', '--session', LEAD.id]);
    expect(away.code, away.err).toBe(0);
    expect((await merging).refused).toContain('The owner closed this merge question');
    expect((await gh(API_MERGE)).refused).toContain('Topics is off for you');

    expect(await press(true)).toBe(200);
    expect((await gh(MERGE)).refused).toContain(PAST_CONSENT);
    expect(await questions()).toEqual([]);
  });

  it('no merge was sent: the security log holds the refusal without his word, and no merge', async () => {
    const log = (await daemon.call('GET', '/v1/audit?limit=200')).text;
    expect(log).toContain('"no-grant"');
    expect(log).not.toContain('git-account.merge.intent');
  });
});
