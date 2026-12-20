import { describe, expect, it } from 'bun:test';
import {
  alertWords,
  DOMAIN_FILE_IDS,
  DOMAIN_FILES,
  DOMAINS_WITHOUT_A_PROJECT_FILE,
  loopsSummary,
  NO_PROJECT_FILE_LINE,
  pullsScreenPath,
  pullsSummary,
  topLevelKeys,
  type WatchRow,
} from '../../../app/features/project-setup/domain-files/domain-files-model.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const row = (over: Partial<WatchRow> = {}): WatchRow => ({
  project: ID,
  watch: true,
  watchedBy: 'you',
  notify: { ciFailed: true, approved: true, ciPassed: false },
  ...over,
});

describe('domain files model', () => {
  it('names each domain, its plugin and the file it keeps for a project', () => {
    expect(DOMAIN_FILE_IDS).toEqual(['loops', 'pulls', 'board']);
    for (const id of DOMAIN_FILE_IDS) {
      expect(DOMAIN_FILES[id].id).toBe(id);
      expect(DOMAIN_FILES[id].plugin).toBe(id);
      expect(DOMAIN_FILES[id].file(ID)).toContain(ID);
      expect(DOMAIN_FILES[id].title).not.toBe('');
      expect(DOMAIN_FILES[id].blurb).not.toBe('');
    }
    expect(DOMAIN_FILES.loops.file(ID)).toBe(`config/loop-projects/${ID}.yaml`);
    expect(DOMAIN_FILES.board.file(ID)).toBe(`state/board/boards/${ID}.json`);
  });

  it('lists the domains with no project file instead of giving them one', () => {
    expect(NO_PROJECT_FILE_LINE).toBe(`Not kept per project yet: ${DOMAINS_WITHOUT_A_PROJECT_FILE.join(', ')}.`);
    expect(NO_PROJECT_FILE_LINE).toContain('Warden');
  });

  it('reads the top-level keys of a YAML text, once each, skipping comments and nesting', () => {
    expect(topLevelKeys('# note\nrun:\n  minutes: 15\nperLoop:\n  x: 1\nrun:\n')).toEqual(['run', 'perLoop']);
    expect(topLevelKeys('')).toEqual([]);
  });

  it('says what the loops file sets, or that the defaults apply', () => {
    expect(loopsSummary({ exists: false, text: '' })).toBe('No file yet. The defaults apply.');
    expect(loopsSummary({ exists: true, text: '# nothing\n' })).toBe('No file yet. The defaults apply.');
    expect(loopsSummary({ exists: true, text: 'run:\n  minutes: 5\nperLoop:\n  a: 1\n' })).toBe('Sets run, perLoop.');
  });

  it('puts the events a row alerts on into words', () => {
    expect(alertWords(row())).toEqual(['CI failed', 'approved']);
    expect(alertWords(row({ notify: { somethingNew: true } }))).toEqual(['somethingNew']);
  });

  it('says how the project is watched and who decided', () => {
    expect(pullsSummary(undefined)).toBe('Not watched: no GitHub account is linked yet.');
    expect(pullsSummary(row({ watch: false }))).toBe('Not watched. You chose this.');
    expect(pullsSummary(row({ watch: false, watchedBy: 'default' }))).toBe('Not watched. Default.');
    expect(pullsSummary(row({ watchedBy: 'default', notify: {} }))).toBe('Watching, no alerts. Default.');
    expect(pullsSummary(row())).toBe('Watching. Alerts: CI failed, approved. You chose this.');
  });

  it('addresses the PRs and CI screen on the daemon', () => {
    expect(pullsScreenPath('work station')).toBe('/d/work%20station/pulls');
  });
});
