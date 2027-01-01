import { describe, expect, it } from 'bun:test';
import { RESTART_AND_FERRETS } from '../../src/restart-words.ts';

/** WHAT A RESTART SAYS TO A PERSON, in plain words: first that the ferrets keep working, then who loses the answer it is writing, and that its chat stays. */
describe('the words of a restart', () => {
  it('begin with the plain news: the ferrets keep working and only Ferretry is away for about a minute', () => {
    expect(
      RESTART_AND_FERRETS.startsWith('Your ferrets keep working. Only Ferretry itself is away for about a minute. '),
    ).toBe(true);
  });
  it('say once how long it takes, and who loses the answer it is writing, and that the chat stays', () => {
    expect(RESTART_AND_FERRETS.split('about a minute')).toHaveLength(2);
    expect(RESTART_AND_FERRETS).toContain('A Kiro ferret loses the answer it is writing');
    expect(RESTART_AND_FERRETS).toContain('on a Mac, so does any ferret other than Claude and Codex');
    expect(RESTART_AND_FERRETS.endsWith('Its chat stays.')).toBe(true);
  });
  it('keep to words a person knows: no harness set, no turn, no holder', () => {
    expect(RESTART_AND_FERRETS).not.toMatch(/\b(turn|holder|daemon|tmux|harness)\b/iu);
  });
});
