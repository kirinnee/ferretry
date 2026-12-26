import { describe, expect, test } from 'bun:test';
import {
  checkRun,
  commitRef,
  endRef,
  folderName,
  identityEnv,
  landing,
  parseCommit,
  parseStatus,
  refRoot,
  sameCommit,
  tryRef,
} from '../../daemon/lib/rebuild/tries.ts';

const run = { task: 'F12', generation: 2 };

describe('names that go into a ref and a folder', () => {
  test.each(['F12', 'a.b-c_d', 'x'.repeat(64)])('%s is a task name', task => {
    expect(checkRun({ task, generation: 1 }).ok).toBe(true);
  });
  test.each(['', '..', 'a..b', 'a/b', '-x', 'a b', 'a.lock', 'a.', 'x'.repeat(65)])('%j is refused', task => {
    expect(checkRun({ task, generation: 1 }).ok).toBe(false);
  });
  test.each([0, -1, 1.5, Number.NaN])('generation %p is refused', generation => {
    expect(checkRun({ task: 'F1', generation }).ok).toBe(false);
  });
  test('a try, and the save at the end of a run, keep their plain name first, then numbered ones', () => {
    expect(tryRef(run, 3, 1)).toBe('refs/ferretry/loops/F12/g2/try-3');
    expect(tryRef(run, 3, 2)).toBe('refs/ferretry/loops/F12/g2/try-3-2');
    expect(commitRef(run, 'abc')).toBe('refs/ferretry/loops/F12/g2/commit/abc');
    expect(endRef(run, 1)).toBe('refs/ferretry/loops/F12/g2/try-end');
    expect(endRef(run, 3)).toBe('refs/ferretry/loops/F12/g2/try-end-3');
  });
});

describe('a repair is no run generation', () => {
  const repair = { task: 'F12', generation: 2, repair: 4_000 };
  test('has a folder and refs no run of the task can name, whatever its generation', () => {
    expect(folderName(repair)).toBe('F12-repair-4000');
    expect(refRoot(repair)).toBe('refs/ferretry/loops/F12/repair-4000');
    expect(commitRef(repair, 'abc')).toBe('refs/ferretry/loops/F12/repair-4000/commit/abc');
    for (const generation of [1, 2, 3, 1_000_001]) {
      expect(folderName({ task: 'F12', generation })).not.toBe(folderName(repair));
      expect(refRoot({ task: 'F12', generation })).not.toBe(refRoot(repair));
    }
    // Neither is inside the other's refs, so a look at one never lists the other.
    expect(refRoot(repair).startsWith(`${refRoot(run)}/`)).toBe(false);
    expect(folderName(repair)).not.toMatch(/-g[0-9]+$/u);
  });
  test('the run keeps its plain names', () => {
    expect(folderName(run)).toBe('F12-g2');
    expect(refRoot(run)).toBe('refs/ferretry/loops/F12/g2');
  });
  test.each([-1, 1.5, Number.NaN])('a repaired pass time of %p is refused', at => {
    expect(checkRun({ ...repair, repair: at }).ok).toBe(false);
  });
  test('a pass time of 0 or more is taken', () => {
    expect(checkRun({ ...repair, repair: 0 }).ok).toBe(true);
  });
});

describe('what git said', () => {
  test('a status lists new, changed and renamed paths (both ends of a rename)', () => {
    expect(parseStatus(' M a.ts\0?? b c.ts\0R  new.ts\0old.ts\0')).toEqual(['a.ts', 'b c.ts', 'new.ts', 'old.ts']);
    expect(parseStatus('')).toEqual([]);
  });

  test('a commit text gives its tree, parents and words; the same ones are the same commit', () => {
    const text = 'tree t1\nparent p1\nauthor a\ncommitter c\n\nOne line\n\nmore\n';
    const facts = parseCommit(text);
    expect(facts).toEqual({ tree: 't1', parents: ['p1'], message: 'One line\n\nmore' });
    expect(sameCommit(facts, { ...facts, message: 'One line\n\nmore\n' })).toBe(true);
    expect(sameCommit(facts, { ...facts, parents: ['p2'] })).toBe(false);
    expect(sameCommit(facts, { ...facts, tree: 't2' })).toBe(false);
    expect(sameCommit(facts, { ...facts, message: 'other' })).toBe(false);
  });
});

describe('a branch only goes forward', () => {
  const at = (current: string | undefined, currentIsBehind: boolean, shaIsBehind: boolean) =>
    landing({ current, sha: 'n', currentIsBehind, shaIsBehind });
  test('new, forward, same, behind and apart', () => {
    expect(at(undefined, false, false)).toBe('create');
    expect(at('o', true, false)).toBe('forward');
    expect(at('n', true, true)).toBe('same');
    expect(at('o', false, true)).toBe('behind');
    expect(at('o', false, false)).toBe('apart');
  });
});

describe('who makes a commit', () => {
  test('the lead’s own identity when there is one, else a fixed name; the time is the one handed in', () => {
    expect(identityEnv({ name: 'Ann', email: 'a@x.invalid' }, 1_700_000_123_999)).toMatchObject({
      GIT_AUTHOR_NAME: 'Ann',
      GIT_COMMITTER_EMAIL: 'a@x.invalid',
      GIT_AUTHOR_DATE: '1700000123 +0000',
    });
    expect(identityEnv({ name: '', email: '' }, 0)).toMatchObject({ GIT_AUTHOR_NAME: 'Ferretry loop' });
  });
});
