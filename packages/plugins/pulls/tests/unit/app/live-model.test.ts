import { describe, expect, it } from 'bun:test';
import { changesThisPull } from '../../../app/lib/live.ts';

const ADDRESS = { project: 'p1', owner: 'Octo', name: 'Demo', number: 7 } as const;

describe('changesThisPull', () => {
  it('is true for the project, repository (any case) and a PR number in the list', () => {
    expect(changesThisPull({ project: 'p1', repo: 'octo/demo', numbers: [3, 7] }, ADDRESS)).toBe(true);
  });
  it('is true when no repository, or no PR number, is named: anything may have moved', () => {
    expect(changesThisPull({ project: 'p1' }, ADDRESS)).toBe(true);
    expect(changesThisPull({ project: 'p1', repo: 'octo/demo' }, ADDRESS)).toBe(true);
  });
  it('is false for another project, repository or PR, and for an empty list of PRs', () => {
    expect(changesThisPull({ project: 'p2', repo: 'octo/demo', numbers: [7] }, ADDRESS)).toBe(false);
    expect(changesThisPull({ project: 'p1', repo: 'octo/other', numbers: [7] }, ADDRESS)).toBe(false);
    expect(changesThisPull({ project: 'p1', repo: 'octo/demo', numbers: [8] }, ADDRESS)).toBe(false);
    expect(changesThisPull({ project: 'p1', repo: 'octo/demo', numbers: [] }, ADDRESS)).toBe(false);
  });
});
