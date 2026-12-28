import { describe, expect, it } from 'bun:test';
import { accountHandle, headerFacts } from '../../../app/features/project-page/header-model.ts';
import { asksWords, checksWords, needItems, needsSentence } from '../../../app/features/project-page/needs-model.ts';
import {
  filesHref,
  PROJECT_TABS,
  prCountWord,
  selectedTab,
  settingsCardHref,
  tabHref,
  TAB_LABEL,
  visibleTabs,
} from '../../../app/features/project-page/tabs-model.ts';
import { ProjectInfoSchema } from '../../../contract/index.ts';
import { PROJECT } from './support/client.ts';

const ALL = { board: true, prs: true, ci: true, issues: true, releases: true } as const;
const NONE = { board: false, prs: false, ci: false, issues: false, releases: false } as const;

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

  it('draws nothing for a source that has not answered, so the strip does not come and go while the page fills', () => {
    expect(needItems(['asks', 'checks'], { checks: { state: 'loading' } })).toEqual([]);
  });

  it('says a source is still being checked once it has been silent for a while, and not after it answered', () => {
    expect(needItems(['asks', 'checks'], { checks: { state: 'loading' } }, true)).toEqual([
      { id: 'asks', note: 'Checking asks…' },
      { id: 'checks', note: 'Checking PRs…' },
    ]);
    expect(needItems(['asks', 'checks'], { asks: ready(0), checks: ready(0) }, true)).toEqual([]);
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
    expect(visibleTabs(ALL)).toEqual(['overview', 'prs', 'ci', 'board', 'files', 'ferrets', 'issues', 'releases']);
    expect(PROJECT_TABS.map(tab => TAB_LABEL[tab])).toEqual([
      'Overview',
      'PRs',
      'CI',
      'Board',
      'Files',
      'Ferrets',
      'Issues',
      'Releases',
    ]);
    expect(TAB_LABEL.settings).toBe('Settings');
  });

  it('hides a tab whose plugin is not offered, and draws Overview, Files and Ferrets always', () => {
    expect(visibleTabs({ ...ALL, board: false })).not.toContain('board');
    expect(visibleTabs(NONE)).toEqual(['overview', 'files', 'ferrets']);
    expect(visibleTabs({ ...NONE, prs: true })).toEqual(['overview', 'prs', 'files', 'ferrets']);
  });

  it('selects what the address names, else the first tab drawn; no tab is the Overview', () => {
    const tabs = visibleTabs({ ...NONE, prs: true });
    expect(selectedTab('?tab=files', tabs)).toBe('files');
    expect(selectedTab('?tab=board', tabs)).toBe('overview');
    expect(selectedTab('?tab=nonsense', tabs)).toBe('overview');
    expect(selectedTab('', tabs)).toBe('overview');
    expect(selectedTab('?x=1&tab=settings', tabs)).toBe('settings');
    expect(selectedTab('?tab=board', [])).toBe('settings');
  });

  it('lets the older addresses arrive at their new tab', () => {
    const tabs = visibleTabs(ALL);
    expect(selectedTab('?tab=runs', tabs)).toBe('ci');
    expect(selectedTab('?tab=more', tabs)).toBe('settings');
    expect(selectedTab('?tab=prs&section=releases', tabs)).toBe('releases');
    expect(selectedTab('?tab=prs&section=issues', tabs)).toBe('issues');
    expect(selectedTab('?tab=prs', tabs)).toBe('prs');
    expect(selectedTab('?tab=prs&section=other', tabs)).toBe('prs');
    // a legacy name whose part is off falls to the first tab drawn, never to nothing
    expect(selectedTab('?tab=runs', visibleTabs(NONE))).toBe('overview');
    expect(selectedTab('?tab=prs&section=issues', visibleTabs(NONE))).toBe('overview');
  });

  it('opens Files for an address with a file search and no tab; a named tab wins; a blank search is no search', () => {
    const tabs = visibleTabs(ALL);
    expect(selectedTab('?find=src%2Fa.ts', tabs)).toBe('files');
    expect(selectedTab('?tab=board&find=src%2Fa.ts', tabs)).toBe('board');
    expect(selectedTab('?tab=nonsense&find=a', tabs)).toBe('overview');
    expect(selectedTab('?find=%20%20', tabs)).toBe('overview');
  });

  it('spells the Files tab with its search, both in the address', () => {
    expect(filesHref('/d/x/projects/p', 'src/a b.ts')).toBe('/d/x/projects/p?tab=files&find=src%2Fa%20b.ts');
    expect(selectedTab(new URL(filesHref('/d/x/projects/p', 'src/a b.ts'), 'http://h').search, visibleTabs(ALL))).toBe(
      'files',
    );
  });

  it('writes the tab into the project’s address', () => {
    expect(tabHref('/d/box/projects/p1', 'ci')).toBe('/d/box/projects/p1?tab=ci');
    expect(tabHref('/d/box/projects/p1', 'settings')).toBe('/d/box/projects/p1?tab=settings');
    // "Paste a link" lands on the repositories card, not on the six cards
    expect(settingsCardHref('/d/box/projects/p1', 'repositories')).toBe(
      '/d/box/projects/p1?tab=settings&card=repositories',
    );
  });

  it('puts a number at PRs only: whole to 99, "99+" from 100, "N+" when it is a floor, nothing for none', () => {
    expect(prCountWord(0)).toBeUndefined();
    expect(prCountWord(7)).toBe('7');
    expect(prCountWord(99)).toBe('99');
    expect(prCountWord(100)).toBe('99+');
    expect(prCountWord(30, true)).toBe('30+');
  });
});

describe('the header facts', () => {
  const NOW = Date.parse('2026-12-19T12:00:00.000Z');

  it('names the login an account id carries', () => {
    expect(accountHandle('github-harbor')).toBe('@harbor');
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
