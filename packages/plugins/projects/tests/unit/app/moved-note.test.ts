import { describe, expect, it } from 'bun:test';
import { movedNote } from '../../../app/features/move-folder/moved-note.ts';
import { PROJECT } from './support/client.ts';

describe('movedNote', () => {
  it('shows the paths and exact manual commands when automatic repair is withheld', () => {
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
    ).toBe(
      "Moved. Review linked worktrees before running repair (Git may change other links): /work/linked: git --git-dir '/work/main/.git' worktree repair '/work/linked'",
    );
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
