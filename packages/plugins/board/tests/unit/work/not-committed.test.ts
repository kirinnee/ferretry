import { describe, it } from 'bun:test';
import should from 'should';
import {
  isBuiltBefore,
  isAllCommitted,
  isNotCommitted,
  LEFT_THERE,
  missingFact,
  NOT_COMMITTED,
  offersCommit,
} from '../../../daemon/lib/work/not-committed.ts';
import type { RealChange } from '../../../daemon/lib/work/real-change.ts';

const read = (more: Partial<Extract<RealChange, { kind: 'read' }>> = {}): RealChange => ({
  ...{ kind: 'read', commits: [], files: [], uncommitted: ['src/badge.ts'], others: [] },
  ...more,
});

describe('whether a change lies in the folder uncommitted', () => {
  it('should be so only when files were written and nothing was committed', () => {
    should(isNotCommitted(read())).be.true();
    should(isNotCommitted(read({ uncommitted: [] }))).be.false();
    should(isNotCommitted(read({ commits: ['a'.repeat(40)] }))).be.false();
    should(isNotCommitted(read({ others: ['a'.repeat(40)] }))).be.false();
  });
  it('should not take a worktree inside the folder for a file: its commits are its own', () => {
    should(isNotCommitted(read({ uncommitted: ['.worktrees/x/'] }))).be.false();
    should(isNotCommitted(read({ uncommitted: ['.worktrees/x/', 'src/badge.ts'] }))).be.true();
  });
  it('should not be claimed when git cannot tell, and be asked again when it had no time', () => {
    should(isNotCommitted({ kind: 'unread', lacks: 'git', why: 'the folder has no git' })).be.false();
    should(isNotCommitted({ kind: 'later', why: 'git took too long' })).be.undefined();
  });
});

describe('whether nothing of it lies there any more', () => {
  it('should be so with no file left, and be claimed by nobody when git cannot tell', () => {
    should(isAllCommitted(read({ uncommitted: [] }))).be.true();
    should(isAllCommitted(read({ uncommitted: ['.worktrees/x/'], commits: ['a'.repeat(40)] }))).be.true();
    should(isAllCommitted(read({ commits: ['a'.repeat(40)] }))).be.false();
    should(isAllCommitted({ kind: 'later', why: 'git took too long' })).be.undefined();
    should(isAllCommitted({ kind: 'unread', lacks: 'git', why: 'no git' })).be.undefined();
  });
});

describe('whether it was built before the work began', () => {
  const nothing = read({ uncommitted: [] });
  it('should be so when git shows a change from before and none since', () => {
    should(isBuiltBefore(read(), nothing)).be.true();
    should(isBuiltBefore(read({ uncommitted: [], commits: ['a'.repeat(40)] }), nothing)).be.true();
    should(isBuiltBefore(read(), read())).be.false();
  });
  it('should not be so when git shows no change at all, or cannot tell', () => {
    should(isBuiltBefore(nothing, nothing)).be.false();
    should(isBuiltBefore(read(), { kind: 'later', why: 'git took too long' })).be.false();
    should(isBuiltBefore({ kind: 'unread', lacks: 'git', why: 'no git' }, nothing)).be.false();
  });
});

describe('what an item of the ferret still needs', () => {
  const item = (words: string, gotIt = true) => ({ words, gotIt, offersCommit: false });
  it('should be nothing once he left it there', () => {
    should(missingFact(item(`${LEFT_THERE}\n\nThe footer says 2026.`))).be.undefined();
  });
  it('should be the line and the press when it says nothing of it', () => {
    const fact = missingFact(item('Both scripts now read seeds through one file.'));
    should(fact?.line).equal(NOT_COMMITTED);
    should(fact?.offer?.options.map(option => option.label)).eql(['Commit it', 'Leave it']);
  });
  it('should take "it is committed" for no such word: git says otherwise', () => {
    should(missingFact(item('It is committed.'))?.line).equal(NOT_COMMITTED);
    should(missingFact(item('Everything is committed on main.'))?.line).equal(NOT_COMMITTED);
  });
  it('should be the press alone when the words say it already', () => {
    for (const words of [
      'It lies in the folder, not committed.',
      'The change is uncommitted.',
      'It is not yet committed.',
      'Nothing is committed.',
      "It isn't committed.",
      'It has not been committed.',
    ]) {
      const fact = missingFact(item(words));
      should(fact?.line).be.undefined();
      should(fact?.offer).be.ok();
    }
  });
  it('should be nothing when it offers it, or says it and asks something else', () => {
    should(missingFact({ ...item('Done.', false), offersCommit: true })).be.undefined();
    should(missingFact(item('Not committed. Which color?', false))).be.undefined();
    should(missingFact(item('Which color?', false))?.line).equal(NOT_COMMITTED);
  });
  it('should know a press about the commit by its label', () => {
    should(offersCommit(['Commit it', 'Leave it'])).be.true();
    should(offersCommit(['Red', 'Blue'])).be.false();
    should(offersCommit([])).be.false();
  });
});
