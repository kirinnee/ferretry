import { describe, expect, it } from 'bun:test';
import { ownerTitle, pullInTitle } from '../../../daemon/lib/notices/words.ts';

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
});
