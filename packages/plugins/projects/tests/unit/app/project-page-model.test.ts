import { describe, expect, it } from 'bun:test';
import { accountHandle, headerFacts } from '../../../app/features/project-page/header-model.ts';
import { asksWords, checksWords, countedNeed } from '../../../app/features/project-page/needs-model.ts';
import { ProjectInfoSchema } from '../../../contract/index.ts';
import { PROJECT } from './support/client.ts';

describe('the needs-you words', () => {
  it('says each count once, plural only past one', () => {
    expect(asksWords(1)).toBe('1 ask');
    expect(asksWords(2)).toBe('2 asks');
    expect(checksWords(1)).toBe('1 red check');
    expect(checksWords(3)).toBe('3 red checks');
  });

  it('counts a source only when it counts something', () => {
    expect(countedNeed(null)).toBeNull();
    expect(countedNeed({ count: 0, to: '/x' })).toBeNull();
    expect(countedNeed({ count: 1, to: '/x' })).toEqual({ count: 1, to: '/x' });
  });
});

describe('the header facts', () => {
  const NOW = Date.parse('2026-12-19T12:00:00.000Z');

  it('names the login an account id carries', () => {
    expect(accountHandle('github-adelphi')).toBe('@adelphi');
    expect(accountHandle('github-a-b')).toBe('@a-b');
    expect(accountHandle('plain')).toBe('@plain');
    expect(accountHandle('trailing-')).toBe('@trailing-');
  });

  it('says the accounts, the repositories and the last sign of life', () => {
    const active = headerFacts(
      ProjectInfoSchema.parse({
        ...PROJECT,
        accounts: ['github-one', 'github-two'],
        lastActivity: '2026-12-19T09:00:00.000Z',
      }),
      NOW,
    );
    expect(active.accounts).toEqual(['@one', '@two']);
    expect(active.age).toBe('active 3h ago');
    expect(active.repos.length).toBeGreaterThan(0);
  });

  it('falls back to when the project was made, and to no account', () => {
    const facts = headerFacts(ProjectInfoSchema.parse({ ...PROJECT, createdAt: '2026-12-17T12:00:00.000Z' }), NOW);
    expect(facts.accounts).toEqual([]);
    expect(facts.age).toBe('created 2d ago');
  });
});
