import { describe, expect, it } from 'bun:test';
import { lineAsRead, ownerLine, ownerTitle, pullInTitle } from '../../../daemon/lib/notices/words.ts';

const PULL = 'https://github.com/acme/app/pull/5402';
const LONG = 'https://github.com/acme/a-repository-with-a-very-long-name/pull/5402';
const told = (name: string) => ({ name, at: '2026-12-30T14:05:00.000Z' });

describe('the title of a pull request nobody takes', () => {
  it('names it and the ferret that was told last', () => {
    expect(ownerTitle(PULL, told(':gate'))).toBe('PR 5402 of app waits: :gate does not answer');
    expect(ownerTitle(PULL, undefined)).toBe('PR 5402 of app waits: no ferret has it');
    expect(ownerTitle('https://example.com/x', told(':gate'))).toBe('A pull request waits: :gate does not answer');
  });

  it('fits in one line of a phone: the number always stands, the repository only where it fits whole', () => {
    expect(ownerTitle(LONG, told(':gate'))).toBe('PR 5402 waits: :gate does not answer');
    expect(pullInTitle(LONG)).toBe('PR 5402');
    expect(pullInTitle(PULL)).toBe('PR 5402 of app');
    const longest = ownerTitle(LONG, told(':a-name-that-goes-on-for-ever-and-ever'));
    expect(longest).toStartWith('PR 5402 waits: :a-name');
    expect(longest).toEndWith(' does not answer');
    expect(longest.length).toBeLessThanOrEqual(50);
  });

  it('reads the same with another ferret or another title, and the longest line there can be is never cut at 700', () => {
    const at = '2026-12-30T14:05:00.000Z';
    // The longest owner and repository GitHub takes, and the longest name of a ferret.
    const url = `https://github.com/${'o'.repeat(39)}/${'r'.repeat(100)}/pull/1234567`;
    const line = (title: string, name: string | undefined): string =>
      ownerLine(
        { url, state: 'conflict', since: at, openedAt: at },
        { title, story: 'nobody', told: name === undefined ? undefined : told(name) },
      );
    const longest = line('A title that goes on and on '.repeat(9), `:${'n'.repeat(64)}`);
    expect(longest.length).toBeLessThan(700);
    for (const other of [line('Water the garden', ':gate'), line('Water', 'its ferret'), line('Water', undefined)])
      expect(lineAsRead(other)).toBe(lineAsRead(longest));
    expect(lineAsRead(longest)).toEndWith('can not be merged until its branch is brought up to date.');
  });
});
