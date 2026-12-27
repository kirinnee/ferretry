import { describe, expect, it } from 'bun:test';
import { parsePlaced } from '../../../app/features/repository-pick/placement-api.ts';

describe('the placement the computer sends', () => {
  it("reads a row whose why is project-is-repository, with the computer's own words", () => {
    const placed = parsePlaced({
      base: '/work/anna',
      mode: 'straight-in',
      facts: { taken: ['.git'], inProject: [], onComputer: [] },
      rows: [
        {
          id: 1,
          why: 'project-is-repository',
          words: 'This project is itself a repository, so nothing is copied into it.',
        },
      ],
      key: { present: false, linked: false },
    });
    expect(placed.rows[0]?.why).toBe('project-is-repository');
    expect(placed.rows[0]?.words).toContain('nothing is copied into it');
  });
});
