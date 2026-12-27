import { describe, expect, it } from 'bun:test';
import {
  accountsAfter,
  chosenAccount,
  hasGithubRepos,
  isChange,
  keyNoticeLine,
  pushLine,
} from '../../../app/features/project-setup/github-model.ts';

const octocat = { id: 'acc_1', login: 'octocat' };
const hubot = { id: 'acc_2', login: 'hubot' };
const github = (path: string, account?: string) => ({
  path,
  remote: `https://github.com/o/${path}`,
  provider: 'github' as const,
  ...(account === undefined ? {} : { account }),
});

describe('whether there is an account to pick', () => {
  it('is only for a project with a GitHub repo', () => {
    expect(hasGithubRepos([{ path: 'a' }, { path: 'b', remote: 'https://git.example.com/x/y' }])).toBe(false);
    expect(hasGithubRepos([{ path: 'a' }, github('b')])).toBe(true);
    expect(hasGithubRepos([])).toBe(false);
  });
});

describe('which account is the project’s', () => {
  it('is the person’s pick first, else the project’s first account while it is still connected', () => {
    expect(chosenAccount(null, ['acc_2', 'acc_1'], [octocat, hubot])).toBe(hubot);
    expect(chosenAccount(null, ['gone'], [octocat, hubot])).toBeUndefined();
    expect(chosenAccount('acc_1', ['acc_2'], [octocat, hubot])).toBe(octocat);
    expect(chosenAccount(null, ['acc_2'], [octocat, hubot])).toBe(hubot);
    expect(chosenAccount(null, undefined, [octocat, hubot])).toBeUndefined();
    // A pick of an account that is no longer connected falls back to what the project has.
    expect(chosenAccount('gone', ['acc_2'], [octocat, hubot])).toBe(hubot);
  });

  it('is a change only when it is not already the project’s first account', () => {
    expect(isChange(octocat, undefined)).toBe(true);
    expect(isChange(octocat, ['acc_2'])).toBe(true);
    expect(isChange(octocat, ['acc_1', 'acc_2'])).toBe(false);
    expect(isChange(undefined, ['acc_1'])).toBe(false);
  });
});

describe('what the press writes', () => {
  it('is just the picked account for a project whose repos use the project’s account', () => {
    expect(accountsAfter('acc_1', [github('a'), github('b')])).toEqual(['acc_1']);
  });

  it('keeps an account a repo names for itself, after the picked one, once', () => {
    expect(accountsAfter('acc_1', [github('a', 'acc_2'), github('b', 'acc_1'), github('c', 'acc_2')])).toEqual([
      'acc_1',
      'acc_2',
    ]);
  });
});

describe('the words', () => {
  it('says plainly who ferrets push as', () => {
    expect(pushLine('octocat')).toBe('Ferrets here push as @octocat.');
  });
});

describe('the key sentence before the press', () => {
  it('New project says the key belongs to the account and that skipping adds none; settings has no skip half', () => {
    expect(keyNoticeLine('anna', true)).toBe(
      "This adds a key to @anna at GitHub, used only by this project's ferrets. Skipping adds none.",
    );
    expect(keyNoticeLine('anna', false)).toBe(
      "This adds a key to @anna at GitHub, used only by this project's ferrets.",
    );
  });
});
