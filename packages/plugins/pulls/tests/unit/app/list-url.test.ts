import { describe, expect, it } from 'bun:test';
import { readScope, withScope } from '../../../app/features/list/list-url.ts';

describe('what the address says about a PR list', () => {
  it('reads the repository a press on it named, beside the filter, and nothing else', () => {
    expect(readScope('?tab=prs&repo=octo~demo&filter=failing')).toEqual({ filter: 'failing', repo: 'octo~demo' });
    expect(readScope('?tab=prs&repo=')).toEqual({});
  });

  it('writes the repository, and a key set to undefined is cleared, every other parameter kept', () => {
    expect(withScope('/d/box/projects/p', '?tab=prs&filter=mine', { repo: 'octo~demo' })).toBe(
      '/d/box/projects/p?tab=prs&filter=mine&repo=octo%7Edemo',
    );
    expect(withScope('/d/box/projects/p', '?tab=prs&repo=octo~demo', { repo: undefined })).toBe(
      '/d/box/projects/p?tab=prs',
    );
  });
});
