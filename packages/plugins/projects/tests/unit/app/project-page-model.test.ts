import { describe, expect, it } from 'bun:test';
import { accountHandle, headerFacts } from '../../../app/features/project-page/header-model.ts';
import {
  asksWords,
  checksWords,
  countedNeed,
  NO_NEEDS,
  needsSentence,
} from '../../../app/features/project-page/needs-model.ts';
import {
  PROJECT_TABS,
  selectedTab,
  tabHref,
  TAB_LABEL,
  visibleTabs,
} from '../../../app/features/project-page/tabs-model.ts';
import { ProjectInfoSchema } from '../../../contract/index.ts';
import { PROJECT } from './support/client.ts';

const ALL = { board: true, prs: true, runs: true } as const;

describe('the needs-you words', () => {
  it('says each count once, plural only past one', () => {
    expect(asksWords(1)).toBe('1 ask');
    expect(asksWords(2)).toBe('2 asks');
    expect(checksWords(1)).toBe('1 red check');
    expect(checksWords(3)).toBe('3 red checks');
  });

  it('joins what needs the owner and says nothing when nothing does', () => {
    const need = (count: number) => ({ count, to: '/x' });
    expect(needsSentence({ asks: need(2), checks: need(1) })).toBe('2 asks, 1 red check');
    expect(needsSentence({ asks: need(2), checks: null })).toBe('2 asks');
    expect(needsSentence({ asks: null, checks: need(4) })).toBe('4 red checks');
    expect(needsSentence(NO_NEEDS)).toBeNull();
  });

  it('counts a source only when it counts something', () => {
    expect(countedNeed(null)).toBeNull();
    expect(countedNeed({ count: 0, to: '/x' })).toBeNull();
    expect(countedNeed({ count: 1, to: '/x' })).toEqual({ count: 1, to: '/x' });
  });
});

describe('the tabs', () => {
  it('draws every tab when every plugin is offered, in the design’s order', () => {
    expect(visibleTabs(ALL)).toEqual(['board', 'prs', 'ferrets', 'files', 'runs', 'more']);
    expect(PROJECT_TABS.map(tab => TAB_LABEL[tab])).toEqual(['Board', 'PRs', 'Ferrets', 'Files', 'Runs', 'More']);
  });

  it('hides a tab whose plugin is not offered', () => {
    expect(visibleTabs({ board: false, prs: true, runs: false })).toEqual(['prs', 'ferrets', 'files', 'more']);
    expect(visibleTabs({ board: false, prs: false, runs: false })).toEqual(['ferrets', 'files', 'more']);
  });

  it('selects what the address names, else the first tab drawn', () => {
    const tabs = visibleTabs({ board: false, prs: true, runs: false });
    expect(selectedTab('?tab=files', tabs)).toBe('files');
    expect(selectedTab('?tab=board', tabs)).toBe('prs');
    expect(selectedTab('?tab=nonsense', tabs)).toBe('prs');
    expect(selectedTab('', tabs)).toBe('prs');
    expect(selectedTab('?x=1&tab=more', tabs)).toBe('more');
    expect(selectedTab('?tab=board', [])).toBe('more');
  });

  it('writes the tab into the project’s address', () => {
    expect(tabHref('/d/box/projects/p1', 'runs')).toBe('/d/box/projects/p1?tab=runs');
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
