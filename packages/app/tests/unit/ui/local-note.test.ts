import { describe, expect, it } from 'bun:test';
import { localNote } from '../../../src/ui/local-models-note.tsx';
import { localModelsFixture, PULL } from '../../support/local-models.ts';

describe('localNote', () => {
  it('keeps a sentence whole when it does not end in the command, and when it is only the command', () => {
    expect(localNote(localModelsFixture('not-running'))?.command).toBe(PULL);
    expect(localNote(localModelsFixture('not-running'))?.message).toContain('Start it');
    expect(localNote(localModelsFixture('none-pulled', { message: PULL }))?.message).toBe(PULL);
    expect(localNote(localModelsFixture('none-pulled', { message: `Run: ${PULL}` }))?.message).toBe(`Run: ${PULL}`);
  });

  it('shows no command for a state where typing one cannot help', () => {
    for (const state of ['unreadable', 'refused', 'disabled'] as const) {
      const note = localNote(localModelsFixture(state));
      expect(note?.command).toBeNull();
      expect(note?.message).toBe(localModelsFixture(state).message);
    }
  });
});
