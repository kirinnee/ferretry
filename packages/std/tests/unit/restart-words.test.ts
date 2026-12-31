import { describe, expect, it } from 'bun:test';
import { RESTART_AND_FERRETS, restartWords } from '../../src/restart-words.ts';

/** WHAT A RESTART SAYS TO A PERSON, in plain words: first that the ferrets keep working, then who loses the answer it is writing, and that its chat stays. */
const KEEP = 'Your ferrets keep working. Only Ferretry itself is away for about a minute.';

describe('the words of a restart where nobody knows who loses the answer', () => {
  it('begin with the plain news: the ferrets keep working and only Ferretry is away for about a minute', () => {
    expect(RESTART_AND_FERRETS.startsWith(`${KEEP} `)).toBe(true);
    expect(restartWords()).toBe(RESTART_AND_FERRETS);
  });
  it('say once how long it takes, and who can lose the answer it is writing, and that the chat stays', () => {
    expect(RESTART_AND_FERRETS.split('about a minute')).toHaveLength(2);
    expect(RESTART_AND_FERRETS).toContain('A Kiro ferret loses the answer it is writing');
    expect(RESTART_AND_FERRETS).toContain('on a Mac, so does any ferret other than Claude and Codex');
    expect(RESTART_AND_FERRETS.endsWith('Its chat stays.')).toBe(true);
  });
  it('keep to words a person knows: no harness set, no turn, no holder', () => {
    expect(RESTART_AND_FERRETS).not.toMatch(/\b(turn|holder|daemon|tmux|harness)\b/iu);
  });
});

describe('the words of a restart where the ferrets that lose the answer are known', () => {
  it('say nothing of a loss when no running ferret would lose its answer', () => {
    expect(restartWords([])).toBe(KEEP);
  });
  it('name one ferret by its callsign and its maker', () => {
    expect(restartWords([{ callsign: 'Mara', harness: 'kiro' }])).toBe(
      `${KEEP} Mara (Kiro) loses the answer it is writing. Its chat stays.`,
    );
  });
  it('name two or three together, each by its maker', () => {
    expect(
      restartWords([
        { callsign: 'Mara', harness: 'kiro' },
        { callsign: 'Tobi', harness: 'opencode' },
      ]),
    ).toBe(`${KEEP} Mara (Kiro) and Tobi (OpenCode) lose the answer they are writing. Their chats stay.`);
    expect(
      restartWords([
        { callsign: 'Mara', harness: 'kiro' },
        { callsign: 'Tobi', harness: 'kiro' },
        { callsign: 'Ines', harness: 'copilot' },
      ]),
    ).toContain('Mara (Kiro), Tobi (Kiro) and Ines (Copilot) lose the answer they are writing.');
  });
  it('call a maker nobody named here by its key', () => {
    expect(restartWords([{ callsign: 'Mara', harness: 'newmaker' }])).toContain('Mara (newmaker) loses');
  });
});
