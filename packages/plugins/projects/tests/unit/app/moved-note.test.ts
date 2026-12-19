import { describe, expect, it } from 'bun:test';
import { movedNote } from '../../../app/features/move-folder/moved-note.ts';
import { PROJECT } from './support/client.ts';

describe('movedNote', () => {
  it('introduces the reports without flattening paths and commands into prose', () => {
    expect(
      movedNote({
        ...PROJECT,
        worktrees: {
          repaired: 0,
          left: 1,
          reports: [
            { path: '/work/linked', command: "git --git-dir '/work/main/.git' worktree repair '/work/linked'" },
          ],
        },
      }),
    ).toBe('Moved. Review these worktrees before running any repair. Git repair may change other links.');
  });
  it('explains uncertain ownership without offering a command', () => {
    const note = movedNote({
      ...PROJECT,
      worktrees: {
        repaired: 0,
        left: 1,
        reports: [
          { path: '/work/other', reason: 'This path belongs to another repository; no repair command offered.' },
        ],
      },
    });
    expect(note).toContain('Review these worktrees');
    expect(note).not.toContain('undefined');
    expect(note).not.toContain('git --git-dir');
  });
  it('says how many linked worktrees were repaired, and how many were left', () => {
    expect(movedNote({ ...PROJECT, worktrees: { repaired: 3, left: 0 } })).toBe('Moved. 3 linked worktrees repaired.');
    expect(movedNote({ ...PROJECT, worktrees: { repaired: 1, left: 2 } })).toBe(
      'Moved. 1 linked worktree repaired, 2 left (folder gone, or git could not fix it).',
    );
  });

  it('says nothing when the project had no linked worktrees, or no move happened', () => {
    expect(movedNote({ ...PROJECT, worktrees: { repaired: 0, left: 0 } })).toBeUndefined();
    expect(movedNote(PROJECT)).toBeUndefined();
  });
});
