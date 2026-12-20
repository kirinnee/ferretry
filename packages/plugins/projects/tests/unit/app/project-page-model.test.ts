import { describe, expect, it } from 'bun:test';
import { accountHandle, headerFacts } from '../../../app/features/project-page/header-model.ts';
import { asksWords, checksWords, needItems, needsSentence } from '../../../app/features/project-page/needs-model.ts';
import {
  filesHref,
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

  const ready = (count: number) => ({ state: 'ready' as const, need: { count, to: '/x' } });

  it('draws a ready count to tap, and nothing for a ready zero or a hidden source', () => {
    expect(needItems(['asks', 'checks'], { asks: ready(2), checks: ready(0) })).toEqual([
      { id: 'asks', button: { words: '2 asks', to: '/x' } },
    ]);
    expect(needItems(['asks', 'checks'], { asks: ready(0), checks: { state: 'hidden' } })).toEqual([]);
    expect(needItems([], {})).toEqual([]);
  });

  it('joins what has a count into one sentence, and says nothing when nothing does', () => {
    expect(needsSentence({ asks: ready(2), checks: ready(1) })).toBe('2 asks, 1 red check');
    expect(needsSentence({ asks: ready(2), checks: ready(0) })).toBe('2 asks');
    expect(needsSentence({ asks: { state: 'failed' }, checks: ready(4) })).toBe('4 red checks');
    expect(needsSentence({})).toBeNull();
  });

  it('says a source is still being checked until it has answered', () => {
    expect(needItems(['asks', 'checks'], { checks: { state: 'loading' } })).toEqual([
      { id: 'asks', note: 'Checking asks…' },
      { id: 'checks', note: 'Checking PRs…' },
    ]);
  });

  it('says a failed source could not be checked, beside the last count it knew when it knew one', () => {
    expect(needItems(['checks'], { checks: { state: 'failed' } })).toEqual([
      { id: 'checks', note: 'Couldn’t check PRs' },
    ]);
    expect(needItems(['checks'], { checks: { state: 'failed', last: { count: 2, to: '/x' } } })).toEqual([
      { id: 'checks', note: 'Couldn’t check PRs', button: { words: '2 red checks', to: '/x' } },
    ]);
    expect(needItems(['asks'], { asks: { state: 'failed', last: { count: 0, to: '/x' } } })).toEqual([
      { id: 'asks', note: 'Couldn’t check asks' },
    ]);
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

  it('opens Files for an address with a file search and no tab; a named tab wins; a blank search is no search', () => {
    const tabs = visibleTabs(ALL);
    expect(selectedTab('?find=src%2Fa.ts', tabs)).toBe('files');
    expect(selectedTab('?tab=board&find=src%2Fa.ts', tabs)).toBe('board');
    expect(selectedTab('?tab=nonsense&find=a', tabs)).toBe('board');
    expect(selectedTab('?find=%20%20', tabs)).toBe('board');
  });

  it('spells the Files tab with its search, both in the address', () => {
    expect(filesHref('/d/x/projects/p', 'src/a b.ts')).toBe('/d/x/projects/p?tab=files&find=src%2Fa%20b.ts');
    expect(selectedTab(new URL(filesHref('/d/x/projects/p', 'src/a b.ts'), 'http://h').search, visibleTabs(ALL))).toBe(
      'files',
    );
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
