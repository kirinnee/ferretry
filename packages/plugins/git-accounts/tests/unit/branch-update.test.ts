/** "Update a branch": the pull request is read right before, and its own branch decides. */
import { describe, expect, test } from 'bun:test';
import { updateBranch } from '../../daemon/features/gh-run/branch-update.ts';

const SHA = 'c'.repeat(40);
const head = (ref: string, home = 'acme/app', main = 'main') => ({
  head: { ref, sha: SHA, repo: { full_name: home, default_branch: main } },
});
const ports = (answers: Readonly<Record<string, unknown>>) => {
  const asked: string[] = [];
  return {
    asked,
    read: async (path: string) => {
      asked.push(path);
      if (answers[path] === 'down') throw new Error('down');
      return answers[path] === undefined ? { status: 404, body: {} } : { status: 200, body: answers[path] };
    },
    refusal: (repository: string) => (repository === 'acme/app' ? undefined : `Refused: ${repository}`),
  };
};
const PULL = '/repos/acme/app/pulls/12';

describe('gh pr update-branch', () => {
  test('runs for a branch of the project, at the commit that was read, however it was named', async () => {
    const answers = { [PULL]: head('apples'), '/repos/acme/app/pulls?state=open&head=acme:apples': [{ number: 12 }] };
    const run = {
      argv: ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/update-branch', '-f', `expected_head_sha=${SHA}`],
    };
    for (const argv of [
      ['pr', 'update-branch', '12'],
      ['pr', 'update-branch', '-R', 'github.com/Acme/App', '12'],
      ['pr', 'update-branch', '--repo=acme/app', '12'],
      ['pr', 'update-branch', 'https://github.com/acme/app/pull/12'],
      ['pr', 'update-branch', 'apples'],
    ])
      expect(await updateBranch(argv, 'acme/app', ports(answers)), argv.join(' ')).toEqual(run);
    for (const rebase of ['--rebase', '--rebase=true'])
      expect(await updateBranch(['pr', 'update-branch', '12', rebase], 'acme/app', ports(answers))).toEqual({
        refused: expect.stringContaining('For a rebase use git'),
      });
    // The address asked for counts, not another one that stands in the command.
    const api = [
      'api',
      '-H',
      'repos/acme/x/pulls/1/update-branch',
      '-X',
      'PUT',
      '/repos/acme/app/pulls/12/update-branch',
    ];
    expect(await updateBranch(api, undefined, ports(answers))).toEqual(run);
  });

  test('its branch is the default branch: that is a push to it, and refused', async () => {
    for (const argv of [
      ['pr', 'update-branch', '12'],
      ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/update-branch'],
    ])
      expect(await updateBranch(argv, 'acme/app', ports({ [PULL]: head('trunk', 'acme/app', 'trunk') }))).toEqual({
        refused: expect.stringContaining('trunk is the default branch'),
      });
  });

  test('a branch that lives in another repository is that repository’s', async () => {
    const fork = ports({ [PULL]: head('apples', 'Someone/app') });
    expect(await updateBranch(['pr', 'update-branch', '12'], 'acme/app', fork)).toEqual({
      refused: 'Refused: someone/app',
    });
  });

  test('a pull request nobody can read, a fork that is gone, or none named: refused, nothing guessed', async () => {
    const gone = { head: { ref: 'apples', sha: SHA, repo: null } };
    for (const answers of [{}, { [PULL]: 'down' }, { [PULL]: gone }, { [PULL]: {} }])
      expect(await updateBranch(['pr', 'update-branch', '12'], 'acme/app', ports(answers))).toEqual({
        refused: expect.stringContaining('was not updated'),
      });
    const none = ports({});
    for (const argv of [
      ['pr', 'update-branch'],
      ['pr', 'update-branch', '1', '2'],
      ['pr', 'update-branch', '1', '--x'],
    ])
      expect(await updateBranch(argv, 'acme/app', none)).toEqual({ refused: expect.stringContaining('Name one') });
    expect(await updateBranch(['pr', 'update-branch', '1'], undefined, none)).toMatchObject({
      refused: expect.any(String),
    });
    expect(none.asked).toEqual([]);
    expect(await updateBranch(['pr', 'update-branch', 'no such'], 'acme/app', none)).toMatchObject({
      refused: expect.stringContaining('Name one'),
    });
  });
});
