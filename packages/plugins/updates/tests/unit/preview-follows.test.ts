import { describe, it } from 'bun:test';
import should from 'should';
import { followsPreviewBranch } from '../../contract/index.ts';

/** The first five were all seen in `nix profile list --json` on a real Nix 2.36.1. */
const FOLLOWS = [
  'github:kirinnee/ferretry/rebuild%2Fpreview',
  'github:kirinnee/ferretry/rebuild/preview',
  'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview',
  'git+https://github.com/kirinnee/ferretry.git?ref=rebuild/preview&shallow=1',
  'git+https://github.com/kirinnee/ferretry?ref=refs/heads/rebuild/preview',
] as const;

const DOES_NOT = [
  ['another repository', 'git+https://github.com/kirinnee/other?ref=rebuild/preview'],
  ['another owner', 'git+https://github.com/someone/ferretry?ref=rebuild/preview'],
  ['another owner, github form', 'github:someone/ferretry/rebuild/preview'],
  ['the main branch', 'github:kirinnee/ferretry'],
  ['the main branch, git form', 'git+https://github.com/kirinnee/ferretry'],
  ['a 40-letter commit', 'github:kirinnee/ferretry/0123456789abcdef0123456789abcdef01234567'],
  ['a branch that only starts like it', 'git+https://github.com/kirinnee/ferretry?ref=rebuild/preview-2'],
  ['a file address', 'git+file:///home/someone/ferretry?ref=rebuild/preview'],
  ['an empty text', ''],
] as const;

describe('followsPreviewBranch', () => {
  for (const text of FOLLOWS)
    it(`follows: ${text}`, () => {
      should(followsPreviewBranch(text)).equal(true);
    });

  for (const [name, text] of DOES_NOT)
    it(`does not follow: ${name}`, () => {
      should(followsPreviewBranch(text)).equal(false);
    });

  it('does not follow an entry that has no address', () => {
    should(followsPreviewBranch(undefined)).equal(false);
  });
});
